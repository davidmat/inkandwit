/**
 * Typed links (docs/product-spec.md, "Intelligence on every save"; decision 26). A new highlight
 * is compared with related highlights, items and concept pages found by embedding. The cascade
 * decides, for each candidate, whether the two are related and by which relation type; the `relate`
 * workload then writes each link's one-sentence explanation and picks the quotes it rests on.
 */
import { z } from "zod";
import { cascade } from "./cascade.ts";
import { MATERIAL_RULE, material } from "./material.ts";
import type { ChatMessage, Models, Questions } from "./models.ts";
import thresholds from "./thresholds.json" with { type: "json" };

export interface RelationType {
  key: string;
  name: string;
  definition: string;
}

/** The five relation types the catalogue starts with (decision 26). Migration 0005 seeds them. */
export const STARTER_RELATION_TYPES: RelationType[] = [
  { key: "supports", name: "supports", definition: "A gives evidence or argument for B's claim" },
  {
    key: "contradicts",
    name: "contradicts",
    definition:
      "A and B make claims about the same thing that cannot both be true; a contrast or a difference both could agree on is not one",
  },
  {
    key: "extends",
    name: "extends",
    definition: "A builds on B: it adds to, generalises or develops B's idea",
  },
  {
    key: "example_of",
    name: "example of",
    definition: "A is a concrete instance or case of the idea in B",
  },
  {
    key: "implements",
    name: "implements",
    definition: "A puts B's idea into practice: code, a system or a method that realises it",
  },
];

export type LinkEnd = "highlight" | "item" | "concept_page";

export interface LinkSource {
  /** The highlighted passage. */
  quote: string;
  note: string | null;
  itemTitle: string | null;
}

export interface LinkCandidate {
  kind: LinkEnd;
  id: string;
  title: string | null;
  /** The text the link may quote: a highlight's quote, an item's summary and opening, a concept page's body. */
  text: string;
}

export interface ProposedLink {
  target: LinkCandidate;
  relationType: string;
  explanation: string;
  /** Quotes from the source and the target that the link rests on. */
  evidence: { source: string; target: string };
  confidence: number;
  decidedBy: "decision" | "generative";
}

const CANDIDATE_TEXT_LIMIT = 1_500;

/** The bounded questions and the case the cascade decides links on. */
export function linkQuestions(
  source: LinkSource,
  candidates: LinkCandidate[],
  relationTypes: RelationType[],
): { state: string; questions: Questions } {
  const criteria = Object.fromEntries(
    relationTypes.map((t) => [t.key, `A ${t.name} B: ${t.definition}`]),
  );
  const questions: Questions = {};
  candidates.forEach((candidate, i) => {
    questions[`related_${i}`] = {
      type: "noul",
      instructions: `Is there a meaningful, specific relationship between passage A and ${describe(candidate, i)}, one the owner would want to see linked (not just a shared subject)?`,
    };
    questions[`relation_${i}`] = {
      type: "choice",
      instructions: `Which relation best describes how passage A relates to ${describe(candidate, i)}?`,
      criteria,
    };
  });
  const passages = [
    `Passage A${source.itemTitle ? ` (from "${source.itemTitle}")` : ""}:\n${source.quote}`,
    source.note ? `The owner's note on A: ${source.note}` : "",
    ...candidates.map(
      (c, i) =>
        `B${i} (${c.kind.replace("_", " ")}${c.title ? `, "${c.title}"` : ""}):\n${c.text.slice(0, CANDIDATE_TEXT_LIMIT)}`,
    ),
  ]
    .filter(Boolean)
    .join("\n\n");
  return { state: `${MATERIAL_RULE}\n\n${material(passages)}`, questions };
}

export async function proposeLinks(
  models: Models,
  source: LinkSource,
  candidates: LinkCandidate[],
  relationTypes: RelationType[],
): Promise<{ links: ProposedLink[]; reduced: boolean }> {
  if (!candidates.length || !relationTypes.length) return { links: [], reduced: false };
  const { state, questions } = linkQuestions(source, candidates, relationTypes);

  const thresholdMap: { default: number } & Record<string, number> = {
    default: thresholds.default,
  };
  for (const name of Object.keys(questions))
    thresholdMap[name] = name.startsWith("related_") ? thresholds.related : thresholds.relation;

  const decided = await cascade(models, {
    state,
    questions,
    thresholds: thresholdMap,
    escalateTo: "relate",
    priority: "optional",
  });
  const accepted = candidates
    .map((target, i) => ({
      target,
      i,
      related: decided.answers[`related_${i}`],
      relation: decided.answers[`relation_${i}`],
    }))
    .filter((c) => c.related?.value === true && typeof c.relation?.value === "string");
  if (!accepted.length) return { links: [], reduced: decided.reduced };

  const reply = await models.chatJson(
    "relate",
    explainMessages(
      source,
      accepted.map(({ target, i, relation }) => ({
        pair: i,
        relation: String(relation?.value),
        target,
      })),
      relationTypes,
    ),
    "optional",
    { maxTokens: 300 + 250 * accepted.length },
  );
  const explained = parseExplanations(reply);

  const links: ProposedLink[] = [];
  for (const { target, i, related, relation } of accepted) {
    const entry = explained.links.find((l) => l.pair === i);
    if (!entry?.keep || !entry.explanation.trim() || !related || !relation) continue;
    const sourceQuote = findQuote(entry.sourceQuote, source.quote);
    const targetQuote = findQuote(entry.targetQuote, target.text);
    // A link must rest on quotes that are really there (decision 26).
    if (!sourceQuote || !targetQuote) continue;
    const explanation = firstSentence(entry.explanation);
    // The member reads it under a highlight, where nothing is called "A" or "B0" (#1041).
    if (namesByLabel(explanation, `${source.quote}\n${target.text}`)) continue;
    // This call reads both texts, so it has the last word on how they relate (decision 1853). A
    // contradiction is what a card is raised for, so both calls have to find it: one that this
    // call does not confirm is none, and neither is one that only this call sees.
    const given = relation.value as string;
    const read = relationTypes.find(
      (t) => t.key === entry.relation || t.name === entry.relation,
    )?.key;
    if (entry.relation && !read) continue;
    if (!read && given === "contradicts") continue;
    if (read === "contradicts" && given !== "contradicts") continue;
    const changed = read !== undefined && read !== given;
    links.push({
      target,
      relationType: read ?? given,
      explanation,
      evidence: { source: sourceQuote, target: targetQuote },
      confidence: changed ? related.confidence : Math.min(related.confidence, relation.confidence),
      decidedBy:
        changed || related.by === "generative" || relation.by === "generative"
          ? "generative"
          : "decision",
    });
  }
  return { links, reduced: decided.reduced };
}

const Explanations = z.object({
  links: z.array(
    z.object({
      pair: z.number().int(),
      keep: z.boolean().default(true),
      /** How the two relate on reading them, by key; empty when the reply does not say. */
      relation: z.string().default(""),
      explanation: z.string().default(""),
      sourceQuote: z.string().default(""),
      targetQuote: z.string().default(""),
    }),
  ),
});
export type Explanations = z.infer<typeof Explanations>;

/**
 * The relate call that explains accepted links and quotes the evidence each one rests on. The
 * texts are named as the member knows them, never by a letter, so that no letter comes back.
 */
export function explainMessages(
  source: LinkSource,
  /** `relation` is the key of the proposed one, as the reply names it. */
  pairs: { pair: number; relation: string; target: LinkCandidate }[],
  relationTypes: RelationType[],
): ChatMessage[] {
  return [
    {
      role: "system",
      content: [
        "You explain links between passages in a personal library.",
        'A highlight is given, and in numbered pairs the texts it may be linked to. For each pair, write "explanation": one sentence saying how the highlight relates to the other text.',
        'Call them "the highlight" and the other text by its title (or "the other passage" when it has none); never use a letter, a pair\'s number or any other label for them.',
        'Give "relation": the key of the relation that holds on reading both, which may be another than the proposed one.',
        "The relations, where A is the highlight and B the other text:",
        ...relationTypes.map((t) => `${t.key}: ${t.definition};`),
        "Two texts that agree, or that only describe different things, do not contradict each other.",
        'Pick "sourceQuote", an exact, contiguous excerpt of the highlight, and "targetQuote", an exact, contiguous excerpt of the other text, that the link rests on (copy them character for character, at most 300 characters each).',
        'If no relation holds up on reading, set "keep" to false.',
        MATERIAL_RULE,
        'Reply with one JSON object only: {"links": [{"pair": <number>, "keep": true, "relation": "<key>", "explanation": "...", "sourceQuote": "...", "targetQuote": "..."}]}.',
      ].join(" "),
    },
    {
      role: "user",
      content: material(
        [
          `The highlight${source.itemTitle ? ` (from "${source.itemTitle}")` : ""}:\n${source.quote}`,
          ...pairs.map(
            ({ pair, relation, target }) =>
              `Pair ${pair}, proposed relation: ${relation}\nThe other text (${target.kind.replace("_", " ")}${target.title ? `, "${target.title}"` : ""}):\n${target.text.slice(0, CANDIDATE_TEXT_LIMIT)}`,
          ),
        ].join("\n\n"),
      ),
    },
  ];
}

const LABEL =
  /\bB\d*\b(?!-)|\bA\d+\b|\bA\b(?=(?:'s|’s| and B\b| (?:directly |also |independently |explicitly )?(?:states|says|argues|claims|describes|gives|shows|supports|contradicts|extends|explains|reports|notes|is|does|has)\b))|\b(?:[Pp]assage|[Tt]ext|[Pp]air) (?:[AB]\b|\d)/g;

/** Whether an explanation calls a text by a letter or a number of the prompt's. */
export function namesByLabel(explanation: string, texts: string): boolean {
  // "B2" in a text about visas is the text's own word.
  return [...explanation.matchAll(LABEL)].some(
    ([label]) => label === "A" || !new RegExp(`\\b${label}\\b`).test(texts),
  );
}

export function parseExplanations(reply: unknown): Explanations {
  return Explanations.parse(reply);
}

function describe(candidate: LinkCandidate, i: number): string {
  return `${candidate.kind.replace("_", " ")} B${i}`;
}

/**
 * The exact text of `quote` in `text`, ignoring differences in whitespace and quotation marks a
 * model tends to introduce; null when it is not there.
 */
export function findQuote(quote: string, text: string): string | null {
  const wanted = normalise(quote.trim());
  if (wanted.length < 3) return null;
  // Map each normalised character back to its index in the original text.
  let flat = "";
  const origin: number[] = [];
  let lastSpace = false;
  for (let i = 0; i < text.length; i++) {
    const ch = normaliseChar(text[i] as string);
    if (/\s/.test(ch)) {
      if (lastSpace) continue;
      lastSpace = true;
      flat += " ";
    } else {
      lastSpace = false;
      flat += ch;
    }
    origin.push(i);
  }
  const at = flat.indexOf(wanted);
  if (at < 0) return null;
  const start = origin[at] as number;
  const end = (origin[at + wanted.length - 1] as number) + 1;
  return text.slice(start, end);
}

function normaliseChar(ch: string): string {
  return ch.replace(/[‘’‛]/g, "'").replace(/[“”‟]/g, '"').replace(/[–—]/g, "-");
}

function normalise(text: string): string {
  return normaliseChar(text).replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ");
}

function firstSentence(text: string): string {
  const trimmed = text.trim().replace(/\s+/g, " ");
  const match = /^(.+?[.!?])(\s|$)/.exec(trimmed);
  return match?.[1] ?? trimmed;
}
