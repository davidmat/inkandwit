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
    definition: "A disputes, refutes or is in tension with B",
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
        relation:
          relationTypes.find((t) => t.key === relation?.value)?.name ?? String(relation?.value),
        target,
      })),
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
    links.push({
      target,
      relationType: relation.value as string,
      explanation: firstSentence(entry.explanation),
      evidence: { source: sourceQuote, target: targetQuote },
      confidence: Math.min(related.confidence, relation.confidence),
      decidedBy:
        related.by === "generative" || relation.by === "generative" ? "generative" : "decision",
    });
  }
  return { links, reduced: decided.reduced };
}

const Explanations = z.object({
  links: z.array(
    z.object({
      pair: z.number().int(),
      keep: z.boolean().default(true),
      explanation: z.string().default(""),
      sourceQuote: z.string().default(""),
      targetQuote: z.string().default(""),
    }),
  ),
});
export type Explanations = z.infer<typeof Explanations>;

/** The relate call that explains accepted links and quotes the evidence each one rests on. */
export function explainMessages(
  source: LinkSource,
  pairs: { pair: number; relation: string; target: LinkCandidate }[],
): ChatMessage[] {
  return [
    {
      role: "system",
      content: [
        "You explain links between passages in a personal library.",
        'For each listed pair, write "explanation": one sentence saying how A relates to B under the given relation,',
        'and pick "sourceQuote", an exact, contiguous excerpt of A, and "targetQuote", an exact, contiguous excerpt of B, that the link rests on (copy them character for character, at most 300 characters each).',
        'If a pair does not hold up on reading, set "keep" to false.',
        MATERIAL_RULE,
        'Reply with one JSON object only: {"links": [{"pair": <number>, "keep": true, "explanation": "...", "sourceQuote": "...", "targetQuote": "..."}]}.',
      ].join(" "),
    },
    {
      role: "user",
      content: material(
        [
          `A${source.itemTitle ? ` (from "${source.itemTitle}")` : ""}:\n${source.quote}`,
          ...pairs.map(
            ({ pair, relation, target }) =>
              `Pair ${pair}: A ${relation} B${pair}\nB${pair} (${target.kind.replace("_", " ")}${target.title ? `, "${target.title}"` : ""}):\n${target.text.slice(0, CANDIDATE_TEXT_LIMIT)}`,
          ),
        ].join("\n\n"),
      ),
    },
  ];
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
