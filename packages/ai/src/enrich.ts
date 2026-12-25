/**
 * Enrichment of a saved item (docs/product-spec.md, "Intelligence on every save"): summary, key
 * points and "why this matters to you" from the `summarise` workload, which also proposes tags and
 * Topics; then one cascade of bounded choices: the item's type, its triage
 * score, and which proposed tags and existing Topics fit.
 */
import { z } from "zod";
import { type CascadeAnswer, cascade } from "./cascade.ts";
import type { ChatMessage, Models, Questions } from "./models.ts";
import thresholds from "./thresholds.json" with { type: "json" };

/** Characters of the item's text sent to models. Enough for the gist of a long article. */
export const TEXT_LIMIT = 24_000;
/** Characters of the item's text the decision model sees beside the summary. */
export const DECIDE_TEXT_LIMIT = 4_000;
/** Length limits the summarise prompt asks for, in words (decision 550). */
export const SUMMARY_WORDS = 30;
export const KEY_POINT_WORDS = 14;
export const WHY_WORDS = 25;
/** Key points kept from a reply that gave more than asked. */
export const MAX_KEY_POINTS = 5;

export interface EnrichInput {
  url: string;
  title: string | null;
  site: string | null;
  type: string;
  /** Whether a site extractor or the URL settled the type, so it is not asked again. */
  typeSettled: boolean;
  language: string | null;
  text: string;
}

/** What the owner's library says about them, for "why this matters to you" and triage. */
export interface OwnerContext {
  /** The owner's largest Topics, most items first. */
  topics: string[];
  /** Recent highlight quotes and notes. */
  recent: string[];
}

export const Renditions = z.object({
  summary: z.string().min(1),
  keyPoints: z
    .array(z.string().min(1))
    .min(1)
    .max(10)
    .transform((points) => points.slice(0, MAX_KEY_POINTS)),
  whyItMatters: z.string().min(1),
  language: z.string().min(2).max(12),
  tags: z.array(z.string().min(1).max(60)).max(12),
  topics: z.array(z.string().min(1).max(80)).max(4),
});
export type Renditions = z.infer<typeof Renditions>;

/** The renditions' lists, which a model may write as one repeated key per item (#205). */
export const RENDITION_LISTS = ["keyPoints", "tags", "topics"] as const;

export function summariseMessages(item: EnrichInput, owner: OwnerContext): ChatMessage[] {
  const context = [
    owner.topics.length ? `The owner's main Topics: ${owner.topics.join(", ")}.` : "",
    owner.recent.length
      ? `Passages the owner highlighted or noted recently:\n${owner.recent.map((r) => `- ${r}`).join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    {
      role: "system",
      content: [
        "You write renditions of an item saved to a personal library.",
        "Write summary, keyPoints and whyItMatters in English, whatever the item's language (translate if needed).",
        "Be brief: the owner scans these at a glance. No filler, no throat-clearing, no 'this article explains'; state the point itself.",
        `summary: the gist in one sentence of at most ${SUMMARY_WORDS} words.`,
        `keyPoints: three to five points, each a short line of at most ${KEY_POINT_WORDS} words; fragments are fine, no full stop needed.`,
        `whyItMatters: one sentence of at most ${WHY_WORDS} words addressed to the owner ("you") on why this item is worth their time, grounded in their Topics and highlights when given; otherwise in what the item offers.`,
        "language: the item's language as a BCP 47 code.",
        "tags: three to eight lowercase English keywords (technologies, techniques, named concepts); topics: one to three broader English subject areas in title case.",
        "Reply with one JSON object only with the keys summary, keyPoints, whyItMatters, language, tags, topics.",
      ].join(" "),
    },
    {
      role: "user",
      content: `${context ? `${context}\n\n` : ""}Item: ${item.title ?? "(untitled)"} (${item.type}, ${item.site ?? item.url})\nURL: ${item.url}\n\n${item.text.slice(0, TEXT_LIMIT)}`,
    },
  ];
}

/**
 * The summary's call in two (decision 999, #554). `gistMessages` is given the item alone, so what
 * it writes says nothing of who saved it and can be kept for every member who saves the same
 * public page. `whyMessages` is given that gist and the owner's context, and writes the one line
 * that is addressed to them. Together they ask for what `summariseMessages` asks for in one call.
 */
export const Gist = Renditions.omit({ whyItMatters: true });
export type Gist = z.infer<typeof Gist>;
export const Why = Renditions.pick({ whyItMatters: true });
/** Lengths of the two answers, in tokens. */
export const GIST_TOKENS = 1_100;
export const WHY_TOKENS = 200;

/** Nothing of a member is in this prompt: only the item. */
export function gistMessages(item: EnrichInput): ChatMessage[] {
  return [
    {
      role: "system",
      content: [
        "You write renditions of an item saved to a personal library.",
        "Write summary and keyPoints in English, whatever the item's language (translate if needed).",
        "Be brief: a reader scans these at a glance. No filler, no throat-clearing, no 'this article explains'; state the point itself.",
        `summary: the gist in one sentence of at most ${SUMMARY_WORDS} words.`,
        `keyPoints: three to five points, each a short line of at most ${KEY_POINT_WORDS} words; fragments are fine, no full stop needed.`,
        "language: the item's language as a BCP 47 code.",
        "tags: three to eight lowercase English keywords (technologies, techniques, named concepts); topics: one to three broader English subject areas in title case.",
        "Reply with one JSON object only with the keys summary, keyPoints, language, tags, topics.",
      ].join(" "),
    },
    {
      role: "user",
      content: `Item: ${item.title ?? "(untitled)"} (${item.type}, ${item.site ?? item.url})\nURL: ${item.url}\n\n${item.text.slice(0, TEXT_LIMIT)}`,
    },
  ];
}

/** The owner's line, from the gist and what their library says about them. */
export function whyMessages(
  item: Pick<EnrichInput, "title" | "type" | "site" | "url">,
  gist: Pick<Gist, "summary" | "keyPoints">,
  owner: OwnerContext,
): ChatMessage[] {
  const context = [
    owner.topics.length ? `The owner's main Topics: ${owner.topics.join(", ")}.` : "",
    owner.recent.length
      ? `Passages the owner highlighted or noted recently:\n${owner.recent.map((r) => `- ${r}`).join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    {
      role: "system",
      content: [
        "An item was saved to a personal library, and you are given its summary and key points.",
        `whyItMatters: one sentence in English of at most ${WHY_WORDS} words addressed to the owner ("you") on why this item is worth their time, grounded in their Topics and highlights when given; otherwise in what the item offers.`,
        "No filler, and do not repeat the summary.",
        "Reply with one JSON object only with the key whyItMatters.",
      ].join(" "),
    },
    {
      role: "user",
      content: `${context ? `${context}\n\n` : ""}Item: ${item.title ?? "(untitled)"} (${item.type}, ${item.site ?? item.url})\nSummary: ${gist.summary}\nKey points:\n${gist.keyPoints.map((p) => `- ${p}`).join("\n")}`,
    },
  ];
}

export function normaliseTag(tag: string): string {
  return tag
    .trim()
    .toLowerCase()
    .replace(/^#/, "")
    .replace(/[\s_]+/g, "-")
    .replace(/[^\p{L}\p{N}.+#-]/gu, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Item types the decision model may choose between for a page no site extractor recognised. */
export const OPEN_TYPES = {
  article:
    "Something to read: an essay, blog post, news story, paper, documentation page or discussion",
  tool: "The home or product page of a tool, app, service or library someone would use, rather than read",
  repo: "A source code repository page",
} as const;

export interface EnrichmentDecision {
  type: string | null;
  /** From 0 (skip) to 1 (read first). */
  triage: number;
  tags: string[];
  /** Existing Topics that fit, by name. */
  topics: string[];
  answers: Record<string, CascadeAnswer>;
  escalated: string[];
  reduced: boolean;
}

export const TRIAGE_SCALE = [
  "Not worth the owner's time",
  "Marginal: only if nothing else is waiting",
  "Reasonable: worth reading at some point",
  "Good: clearly relevant and substantial",
  "Read first: highly relevant to the owner's interests and unusually valuable",
];

/** The bounded questions and the case enrichment puts to the decision cascade. */
export function enrichmentQuestions(
  item: EnrichInput,
  renditions: Pick<Renditions, "summary" | "keyPoints" | "tags">,
  existingTopics: string[],
  owner: Pick<OwnerContext, "topics">,
): { state: string; questions: Questions; tags: string[] } {
  const tags = [...new Set(renditions.tags.map(normaliseTag).filter(Boolean))].slice(0, 8);
  const questions: Questions = {};
  if (!item.typeSettled)
    questions.type = {
      type: "choice",
      instructions: "What kind of thing is this saved page?",
      criteria: OPEN_TYPES,
    };
  questions.triage = {
    type: "score",
    instructions: `How much should the owner prioritise reading this?${owner.topics.length ? ` Their main Topics: ${owner.topics.join(", ")}.` : ""}`,
    criteria: TRIAGE_SCALE,
  };
  tags.forEach((tag, i) => {
    questions[`tag_${i}`] = {
      type: "noul",
      instructions: `Is "${tag}" a fitting keyword tag for this item: something it substantially discusses, not a passing mention?`,
    };
  });
  existingTopics.forEach((topic, i) => {
    questions[`topic_${i}`] = {
      type: "noul",
      instructions: `Does this item belong in the owner's Topic "${topic}"?`,
    };
  });
  const state = [
    `Title: ${item.title ?? "(untitled)"}`,
    `URL: ${item.url}`,
    `Type so far: ${item.type}`,
    `Summary: ${renditions.summary}`,
    `Key points:\n${renditions.keyPoints.map((p) => `- ${p}`).join("\n")}`,
    `Beginning of the text:\n${item.text.slice(0, DECIDE_TEXT_LIMIT)}`,
  ].join("\n\n");
  return { state, questions, tags };
}

export async function decideEnrichment(
  models: Models,
  item: EnrichInput,
  renditions: Renditions,
  existingTopics: string[],
  owner: OwnerContext,
): Promise<EnrichmentDecision> {
  const { state, questions, tags } = enrichmentQuestions(item, renditions, existingTopics, owner);

  const result = await cascade(models, {
    state,
    questions,
    thresholds: enrichmentThresholds(questions),
    escalateTo: "summarise",
    priority: "essential",
    escalationPriority: "optional",
  });
  const { answers } = result;
  const chosenType = answers.type?.value;
  return {
    type: typeof chosenType === "string" && chosenType in OPEN_TYPES ? chosenType : null,
    triage:
      typeof answers.triage?.value === "number" && Number.isFinite(answers.triage.value)
        ? Math.min(1, Math.max(0, answers.triage.value / (TRIAGE_SCALE.length - 1)))
        : 0.5,
    tags: tags.filter((_, i) => answers[`tag_${i}`]?.value === true),
    topics: existingTopics.filter((_, i) => answers[`topic_${i}`]?.value === true),
    answers,
    escalated: result.escalated,
    reduced: result.reduced,
  };
}

function enrichmentThresholds(questions: Questions): { default: number } & Record<string, number> {
  const map: { default: number } & Record<string, number> = { default: thresholds.default };
  for (const name of Object.keys(questions)) {
    const kind = name.replace(/_\d+$/, "") as keyof typeof thresholds;
    map[name] = thresholds[kind] ?? thresholds.default;
  }
  return map;
}

/** The text an item's vector is made from: what it is about, not all of it. */
export function itemEmbeddingText(
  item: Pick<EnrichInput, "title" | "text">,
  summary: string | null,
): string {
  return [item.title ?? "", summary ?? "", item.text.slice(0, 2_000)].filter(Boolean).join("\n\n");
}
