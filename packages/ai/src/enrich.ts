/**
 * Enrichment of a saved item (docs/product-spec.md, "Intelligence on every save"): summary, key
 * points and "why it matters" from the `summarise` workload, which also proposes tags and
 * Topics; then one cascade of bounded choices: the item's type, its triage
 * score, and which proposed tags and existing Topics fit.
 */
import { z } from "zod";
import { type CascadeAnswer, cascade } from "./cascade.ts";
import { MATERIAL_RULE, material } from "./material.ts";
import type { ChatMessage, Models, Questions } from "./models.ts";
import { heldTo, plainLine, wordsIn } from "./prose.ts";
import thresholds from "./thresholds.json" with { type: "json" };

/**
 * Tokens of an item's text the gist is written from (decision 1841): the whole text of almost
 * everything. A longer one is given in parts, from all along it (`gistText`).
 */
export const GIST_TEXT_TOKENS = 30_000;
/** Characters of the item's text the decision model sees beside the summary. */
export const DECIDE_TEXT_LIMIT = 4_000;
/** Length limits the summarise prompts ask for, in words (decisions 550 and 1843). */
export const SUMMARY_WORDS = 30;
export const KEY_POINT_WORDS = 14;
export const WHY_WORDS = 30;
/** Key points kept from a reply that gave more than asked. */
export const MAX_KEY_POINTS = 5;
/**
 * Fewer words than this are not summarised (decision 1842): a summary of a caption, a menu or an
 * empty page is a guess from its title. A post is short by nature, so less will do there.
 */
export const LEAST_WORDS = 20;
export const LEAST_WORDS_OF_A_POST = 5;

export interface EnrichInput {
  url: string;
  title: string | null;
  site: string | null;
  type: string;
  /** Whether a site extractor or the URL settled the type, so it is not asked again. */
  typeSettled: boolean;
  language: string | null;
  text: string;
  /** Where in `text` its sections start (its headings), for a text too long to send whole. */
  sections?: number[];
}

/** What the library says about its member. */
export interface OwnerContext {
  /** The member's largest Topics, most items first: for triage. */
  topics: string[];
  /**
   * The member's own highlights, notes and items nearest in meaning to this item, as lines: the
   * only things the "why it matters" line may tie it to (decision 1843).
   */
  near: string[];
}

/** Whether an item holds enough words of its own to be summarised. */
export function canBeSummarised(item: Pick<EnrichInput, "text" | "type">): boolean {
  return wordsIn(item.text) >= (item.type === "tweet" ? LEAST_WORDS_OF_A_POST : LEAST_WORDS);
}

/** A Topic a gist proposes, with the line that describes it if it is made. */
export interface TopicProposal {
  name: string;
  description: string;
}

/**
 * A gist as a model may write it. What a slip there must not cost the whole answer is let through
 * here and put right in `heldGist`: a language given in words, a tag that is a sentence.
 */
export const Gist = z.object({
  summary: z.string().min(1),
  keyPoints: z
    .array(z.string().min(1))
    .min(1)
    .max(10)
    .transform((points) => points.slice(0, MAX_KEY_POINTS)),
  language: z.string().nullish().catch(null),
  tags: z.array(z.string()).max(40),
  topics: z
    .array(
      z.union([
        z.string().transform((name): TopicProposal => ({ name, description: "" })),
        z.object({ name: z.string(), description: z.string().default("") }),
      ]),
    )
    .max(10),
});
export type Gist = z.infer<typeof Gist>;
/** What the model answers instead when the text is no text, or only says the page is not there. */
export const Unreadable = z.object({ unreadable: z.literal(true) });
export const GistReply = z.union([Unreadable, Gist]);
export type GistReply = z.infer<typeof GistReply>;
export const Why = z.object({ whyItMatters: z.string().min(1) });
export type Renditions = Gist & z.infer<typeof Why>;

/** The renditions' lists, which a model may write as one repeated key per item (#205). */
export const RENDITION_LISTS = ["keyPoints", "tags", "topics"] as const;

/** Lengths of the two answers, in tokens. */
export const GIST_TOKENS = 1_100;
export const WHY_TOKENS = 200;

/** A tag or a Topic is a name: letters, figures, spaces and the few marks names have. */
const NAME = /^[\p{L}\p{N}.][\p{L}\p{M}\p{N} &+#.,'’/()–-]*$/u;
const isName = (name: string, longest: number) =>
  name.length <= longest && NAME.test(name) && /[\p{L}\p{N}]/u.test(name);

/** A language as a BCP 47 code, or null for what is none ("English", "unknown"). */
export function languageCode(language: string | null | undefined): string | null {
  const code = language?.trim() ?? "";
  // "English" has the form of a code; the codes in use have two or three letters.
  if (!/^[a-z]{2,3}(?:-|$)/i.test(code) || code.length > 20) return null;
  try {
    const [found] = Intl.getCanonicalLocales(code);
    return !found || /^(?:und|mul|zxx)\b/.test(found) ? null : found;
  } catch {
    return null;
  }
}

/** A gist held to its brief (decision 1844): plain lines, its lengths, its language, its names. */
export function heldGist(gist: Gist): Gist {
  const points = gist.keyPoints.map(plainLine).filter(Boolean);
  const brief = points.filter((p) => p.split(" ").length <= 2 * KEY_POINT_WORDS);
  return {
    summary: heldTo(plainLine(gist.summary), SUMMARY_WORDS),
    keyPoints: brief.length ? brief : points.slice(0, 1).map((p) => heldTo(p, KEY_POINT_WORDS)),
    language: languageCode(gist.language),
    tags: gist.tags.map((t) => t.trim()).filter((t) => isName(t.replace(/^#/, ""), 60)),
    topics: gist.topics
      .map(({ name, description }) => ({
        name: plainLine(name),
        description: heldTo(plainLine(description), 20),
      }))
      .filter(({ name }) => isName(name, 60)),
  };
}

/** An opening that tells the member who they are ("As a printmaker, …"). */
const WHO_YOU_ARE =
  /^(?:as an?|being an?|since you(?:['’]re| are)|because you(?:['’]re| are)|for an?)\s[^,.]{1,80},\s*/i;

/** The "why it matters" line held to its brief, and never opening with who the member is. */
export function heldWhy(why: string): string {
  const line = plainLine(why);
  const rest = line.replace(WHO_YOU_ARE, "");
  const said = rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : line;
  return heldTo(said, WHY_WORDS);
}

/** About how many tokens a character of this text is: more in scripts a model knows less well. */
function tokensPerCharacter(text: string): number {
  let tokens = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    tokens += code < 0x250 ? 0.25 : code >= 0x2e80 || (code >= 0xe00 && code < 0x1100) ? 1 : 0.5;
  }
  return text.length ? tokens / text.length : 0.25;
}

/** How long one of the parts in the middle of a long text is, in tokens, when there are many. */
const PART_TOKENS = 900;

/**
 * The text a gist is written from: whole up to `GIST_TEXT_TOKENS`. A longer one is given as its
 * opening, parts from all along it (the starts of its sections, or stretches at even distances
 * when it has none) and its end, which is where a paper, a talk or a book says what it found.
 */
export function gistText(
  text: string,
  sections: number[] = [],
  budget = GIST_TEXT_TOKENS,
): { text: string; cut: boolean } {
  const each = tokensPerCharacter(text);
  if (text.length * each <= budget) return { text, cut: false };
  const room = Math.floor(budget / each);
  const openingEnd = wordEdge(text, Math.floor(room * 0.25));
  const endStart = wordEdge(text, text.length - Math.floor(room * 0.25));
  const middle = Math.floor(room * 0.5);
  const most = Math.max(1, Math.floor(middle / (PART_TOKENS / each)));
  const starts = sections.filter((at) => at >= openingEnd && at < endStart).sort((a, b) => a - b);
  // Too few headings to go by say little about where the text goes: even stretches then.
  const from =
    starts.length >= 4
      ? spread(starts, most)
      : Array.from({ length: most }, (_, i) =>
          wordEdge(text, openingEnd + Math.floor(((i + 0.5) * (endStart - openingEnd)) / most)),
        );
  const length = Math.floor(middle / from.length);
  const parts = [text.slice(0, openingEnd)];
  from.forEach((start, i) => {
    const end = Math.min(wordEdge(text, start + length), from[i + 1] ?? endStart, endStart);
    if (end > start) parts.push(text.slice(start, end));
  });
  parts.push(text.slice(endStart));
  return { text: parts.map((p) => p.trim()).join("\n[…]\n"), cut: true };
}

/** At most `most` of the values, at even distances. */
function spread<T>(values: T[], most: number): T[] {
  if (values.length <= most) return values;
  return Array.from(
    { length: most },
    (_, i) => values[Math.floor((i * values.length) / most)] as T,
  );
}

/** The first place at or after `at` where a word ends, and never the middle of a character. */
function wordEdge(text: string, at: number): number {
  const space = text.slice(at, at + 200).search(/\s/);
  if (space >= 0) return at + space;
  const code = text.charCodeAt(at);
  return code >= 0xdc00 && code <= 0xdfff ? at + 1 : at;
}

const named = (item: Pick<EnrichInput, "title" | "type" | "site" | "url">) =>
  `Item: ${item.title ?? "(untitled)"} (${item.type}, ${item.site ?? item.url})`;

/**
 * The summary's two calls (decisions 999, 1000 and 1003). `gistMessages` is given the item alone,
 * so what it writes says nothing of who saved it and is kept once for every member who saves the
 * same public page. `whyMessages` is given that gist and what the member has that is close to it.
 * Nothing of a member is in this prompt: only the item.
 */
export function gistMessages(item: EnrichInput): ChatMessage[] {
  const { text, cut } = gistText(item.text, item.sections);
  return [
    {
      role: "system",
      content: [
        "You write renditions of an item saved to a personal library.",
        "Write from the item's text alone, never from what you know of its title, its author or its address.",
        "Write summary and keyPoints in English, whatever the item's language (translate if needed), as plain text without Markdown.",
        "Be brief: a reader scans these at a glance. No filler, no throat-clearing, no 'this article explains'; state the point itself.",
        `summary: the gist in one sentence of at most ${SUMMARY_WORDS} words; aim for 20.`,
        `keyPoints: three to five points, each a short line of at most ${KEY_POINT_WORDS} words; fragments are fine, no full stop needed.`,
        ...(cut
          ? [
              "The text is long, so you are given parts from all along it. Cover what the whole says, its findings and its end included, not only its opening.",
            ]
          : []),
        "language: the item's language as a BCP 47 code, such as en or pt-BR.",
        "tags: three to six lowercase English keywords (technologies, techniques, named concepts), each in its most usual form.",
        'topics: one or two subjects in English the item belongs under, most fitting first, each {"name": in title case, "description": what belongs under it, in at most 12 words}. Be as specific as the label on a shelf that holds a dozen such items: "Letterpress Printing", not "Technology" or "History".',
        'If the text is not readable language, or only says that the page is missing, blocked or needs signing in, reply with {"unreadable": true} and nothing else.',
        MATERIAL_RULE,
        "Otherwise reply with one JSON object only with the keys summary, keyPoints, language, tags, topics.",
      ].join(" "),
    },
    {
      role: "user",
      content: material(
        `${named(item)}\nURL: ${item.url}\n\n${
          cut
            ? `Parts of a text of ${wordsIn(item.text)} words; […] is where some is left out.\n\n`
            : ""
        }${text}`,
      ),
    },
  ];
}

/** The member's line, from the gist and what of their own is close to the item. */
export function whyMessages(
  item: Pick<EnrichInput, "title" | "type" | "site" | "url">,
  gist: Pick<Gist, "summary" | "keyPoints">,
  owner: Pick<OwnerContext, "near">,
): ChatMessage[] {
  const near = owner.near.length
    ? `\n\nFrom the reader's own library, perhaps close to it:\n${owner.near.map((line) => `- ${line}`).join("\n")}`
    : "";
  return [
    {
      role: "system",
      content: [
        "An item was saved to a personal library, and you are given its summary and key points.",
        `whyItMatters: one plain sentence in English of at most ${WHY_WORDS} words (aim for 18) on what reading the item gives: the answer, method, evidence or argument it holds that the summary does not already say.`,
        "You may also be given passages and items from the reader's own library. If one is about the same specific thing, say what this item adds to it, and name it by its title or a few of its words.",
        "A shared field is not enough: when none is about the same thing, do not mention them, and say only what the item offers. Never force a tie.",
        "You know nothing about the reader. Never say or suggest who they are, what they do or what interests them, and never open with 'As a' or 'For a'.",
        "No filler, and do not repeat the summary.",
        MATERIAL_RULE,
        "Reply with one JSON object only with the key whyItMatters.",
      ].join(" "),
    },
    {
      role: "user",
      content: material(
        `${named(item)}\nSummary: ${gist.summary}\nKey points:\n${gist.keyPoints.map((p) => `- ${p}`).join("\n")}${near}`,
      ),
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

/**
 * What two names of one subject have in common: the words without case, marks, small words and
 * endings. A word that lost an ending (`printing`, `printer`) is marked, so that it is not taken
 * for the bare word, which often names something else (`react`, `reactor`).
 */
export function subjectKey(name: string): string {
  return normaliseTag(name.replace(/&/g, " "))
    .split("-")
    .filter((word) => word && !["the", "a", "an", "of", "and", "in", "for"].includes(word))
    .map((word) => {
      const one = /[^s]s$/.test(word) && word.length > 3 ? word.slice(0, -1) : word;
      const stem = one.replace(/(?:ing|er|or)$/, "");
      return stem !== one && stem.length >= 5 ? `${stem}~` : one;
    })
    .join("-");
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
  /** From 0 (skip) to 1 (read first); null for an item that was not summarised. */
  triage: number | null;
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

/** Tags one item is given at most. */
const MAX_TAGS = 8;

/**
 * The bounded questions and the case enrichment puts to the decision cascade. Without renditions
 * (an item with too little text, decision 1842) only the type is asked.
 */
export function enrichmentQuestions(
  item: EnrichInput,
  renditions: Pick<Renditions, "summary" | "keyPoints" | "tags"> | null,
  existingTopics: (string | TopicProposal)[],
  owner: Pick<OwnerContext, "topics">,
): { state: string; questions: Questions; tags: string[] } {
  const tags = [...new Set((renditions?.tags ?? []).map(normaliseTag).filter(Boolean))].slice(
    0,
    MAX_TAGS,
  );
  const questions: Questions = {};
  if (!item.typeSettled)
    questions.type = {
      type: "choice",
      instructions: "What kind of thing is this saved page?",
      criteria: OPEN_TYPES,
    };
  if (renditions) {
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
        instructions: `Does this item belong in the owner's Topic ${describedTopic(topic)}?`,
      };
    });
  }
  const state = [
    `Title: ${item.title ?? "(untitled)"}`,
    `URL: ${item.url}`,
    `Type so far: ${item.type}`,
    ...(renditions
      ? [
          `Summary: ${renditions.summary}`,
          `Key points:\n${renditions.keyPoints.map((p) => `- ${p}`).join("\n")}`,
        ]
      : []),
    `Beginning of the text:\n${item.text.slice(0, DECIDE_TEXT_LIMIT)}`,
  ].join("\n\n");
  return { state: `${MATERIAL_RULE}\n\n${material(state)}`, questions, tags };
}

/** A Topic as a question names it: its name, and what belongs in it when that was written. */
function describedTopic(topic: string | TopicProposal): string {
  if (typeof topic === "string") return `"${topic}"`;
  return `"${topic.name}"${topic.description ? ` (${topic.description})` : ""}`;
}

export async function decideEnrichment(
  models: Models,
  item: EnrichInput,
  renditions: Pick<Renditions, "summary" | "keyPoints" | "tags"> | null,
  existingTopics: (string | TopicProposal)[],
  owner: Pick<OwnerContext, "topics">,
): Promise<EnrichmentDecision> {
  const { state, questions, tags } = enrichmentQuestions(item, renditions, existingTopics, owner);
  const result = Object.keys(questions).length
    ? await cascade(models, {
        state,
        questions,
        thresholds: enrichmentThresholds(questions),
        escalateTo: "summarise",
        priority: "essential",
        escalationPriority: "optional",
      })
    : { answers: {}, escalated: [], reduced: false };
  const answers: Record<string, CascadeAnswer> = result.answers;
  const chosenType = answers.type?.value;
  return {
    type: typeof chosenType === "string" && chosenType in OPEN_TYPES ? chosenType : null,
    triage:
      renditions === null
        ? null
        : typeof answers.triage?.value === "number" && Number.isFinite(answers.triage.value)
          ? Math.min(1, Math.max(0, answers.triage.value / (TRIAGE_SCALE.length - 1)))
          : 0.5,
    tags: tags.filter((_, i) => answers[`tag_${i}`]?.value === true),
    topics: existingTopics
      .filter((_, i) => answers[`topic_${i}`]?.value === true)
      .map((topic) => (typeof topic === "string" ? topic : topic.name)),
    answers,
    escalated: result.escalated,
    reduced: result.reduced,
  };
}

/** The question whether a Topic about to be made is there already, under this name or another. */
export function sameTopicQuestion(
  proposed: TopicProposal,
  topics: TopicProposal[],
): { state: string; questions: Questions } {
  return {
    state: `${MATERIAL_RULE}\n\n${material(`A new Topic for a library: ${describedTopic(proposed)}`)}`,
    questions: {
      same: {
        type: "choice",
        instructions:
          "Which of the library's Topics is the same subject as the new one, so that items of the two belong on one shelf? One that is only broader, narrower or related is not the same.",
        criteria: {
          none: "None of them: the new Topic is a subject of its own",
          ...Object.fromEntries(topics.map((t, i) => [`topic_${i}`, describedTopic(t)])),
        },
      },
    },
  };
}

/** The Topic that already stands for a proposed one, if any: by its name, or by what it means. */
export async function sameTopic<T extends TopicProposal>(
  models: Models,
  proposed: TopicProposal,
  topics: T[],
): Promise<T | null> {
  const key = subjectKey(proposed.name);
  const byName = topics.find((t) => subjectKey(t.name) === key);
  if (byName || !topics.length) return byName ?? null;
  const { answers } = await cascade(models, {
    ...sameTopicQuestion(proposed, topics),
    thresholds: { default: thresholds.same },
    escalateTo: "summarise",
    priority: "essential",
    escalationPriority: "optional",
  });
  const at = /^topic_(\d+)$/.exec(String(answers.same?.value))?.[1];
  return at === undefined ? null : (topics[Number(at)] ?? null);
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
