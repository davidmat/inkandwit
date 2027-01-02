/**
 * Scoring one case (docs/test-bench.md, "Scoring"; decision 335). Every case gets a score from 0
 * to 1, the parts it is made of, and the output to show beside the other models'. A model call
 * whose answer cannot be used is an outcome too ("failed", score 0), so the comparison counts
 * failures. Material the bench could not load, and a provider that did not answer, are "unavailable"
 * and leave the case out of the scores (decision 1806).
 */
import {
  BudgetRefused,
  CallTimedOut,
  DESCRIBE_INSTRUCTIONS,
  enrichmentQuestions,
  escalationMessages,
  escalationTokens,
  explainMessages,
  explanationTokens,
  faultStatus,
  findQuote,
  GIST_TOKENS,
  Gist,
  gistMessages,
  KEY_POINT_WORDS,
  type LinkCandidate,
  type LinkSource,
  linkQuestions,
  MAX_KEY_POINTS,
  type Models,
  namesByLabel,
  parseExplanations,
  parseJsonReply,
  passing,
  proposeLinks,
  type Questions,
  questionKind,
  RECIPE_MAX_TOKENS,
  RENDITION_LISTS,
  REPAIR_MAX_TOKENS,
  REPAIR_PROMPT,
  type Renditions,
  recipeMessages,
  STARTER_RELATION_TYPES,
  SUMMARY_WORDS,
  sameTopicQuestion,
  thresholdOf,
  WHY_TOKENS,
  WHY_WORDS,
  Why,
  watchTranscript,
  whyMessages,
} from "@library/ai";
import { MIN_PAGE_ENTRIES, type PageEntry, readRecipe, runRecipe } from "@library/sources/recipe";
import type {
  AgentCase,
  BenchWorkload,
  CaseOf,
  DecideCase,
  DescribeCase,
  EmbedCase,
  RecipeCase,
  RelateCase,
  RepairCase,
  SharedOf,
  SummariseCase,
  TranscribeCase,
  WatchCase,
  WebSearchCase,
} from "./cases";
import type { JudgedWorkload, Verdict } from "./judge";

export type Status = "ok" | "failed" | "unavailable";

export interface Outcome {
  status: Status;
  score: number;
  parts: Record<string, number>;
  /** What the model gave, as text to show (JSON for structured replies). */
  output: string;
  /** Why the case lost points, or why it failed, in one line. */
  note: string | null;
  verdict: Verdict | null;
}

/** The case's material could not be loaded (an image or recording gone): not the model's fault. */
export class Unavailable extends Error {}

export interface Media {
  /** The audio of a transcribe case: read aloud by a voice, or the recording. */
  audio(c: TranscribeCase): Promise<Uint8Array>;
  /** The image of a describe case. */
  image(c: DescribeCase): Promise<{ mediaType: string; data: Uint8Array }>;
}

export interface ScoreContext<W extends BenchWorkload> {
  models: Models;
  shared: SharedOf[W];
  /** Marks a reply against the workload's rubric; null in a run without a judge. */
  judge: ((workload: JudgedWorkload, reference: string, reply: string) => Promise<Verdict>) | null;
  media: Media;
  /**
   * embed: the documents' vectors, made once per model before the queries; null when the model's
   * provider did not answer.
   */
  documentVectors?: number[][] | null;
  /** relate: the pair goes through the app's own cascade, the decision model in use in front. */
  cascade?: boolean;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
const mean = (values: number[]) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;

/** One line from an error, for a result row. */
export function reason(error: unknown): string {
  return (error instanceof Error ? error.message : String(error))
    .replace(/\s+/g, " ")
    .slice(0, 300);
}

function failed(error: unknown, output = ""): Outcome {
  // A refused budget is not the model's failure; the run stops on it (see run.ts).
  if (error instanceof BudgetRefused) throw error;
  // Told by the answer's status and never by its words: an outage says nothing about the model.
  if (passing(error) || error instanceof CallTimedOut)
    error = new Unavailable(
      `the provider did not answer (${faultStatus(error) ?? "no answer in time"})`,
    );
  if (error instanceof Unavailable)
    return {
      status: "unavailable",
      score: 0,
      parts: {},
      output,
      note: reason(error),
      verdict: null,
    };
  return { status: "failed", score: 0, parts: {}, output, note: reason(error), verdict: null };
}

function ok(
  score: number,
  parts: Record<string, number>,
  output: string,
  note: string | null,
  verdict: Verdict | null = null,
): Outcome {
  const rounded = Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, round(v)]));
  return { status: "ok", score: round(score), parts: rounded, output, note, verdict };
}

export function normaliseText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\\([\\.#()[\]-])/g, "$1")
    .replace(/[*_`#>]/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** The share of phrases the text contains, and the ones it misses. */
export function coverage(text: string, phrases: string[]): { share: number; missing: string[] } {
  if (!phrases.length) return { share: 1, missing: [] };
  const haystack = normaliseText(text);
  const missing = phrases.filter((p) => !haystack.includes(normaliseText(p)));
  return { share: 1 - missing.length / phrases.length, missing };
}

const missingNote = (missing: string[]) =>
  missing.length
    ? `missing ${missing
        .slice(0, 3)
        .map((m) => JSON.stringify(m.slice(0, 60)))
        .join(", ")}${missing.length > 3 ? ` and ${missing.length - 3} more` : ""}`
    : null;

// ---------------------------------------------------------------------------------------------

export function decideQuestions(c: DecideCase): { state: string; questions: Questions } {
  if (c.kind === "enrichment")
    return enrichmentQuestions(
      { ...c.item, site: new URL(c.item.url).hostname, language: null },
      { summary: c.summary, keyPoints: c.keyPoints, tags: c.tags },
      c.topics,
      { topics: c.ownerTopics ?? [] },
    );
  if (c.kind === "topics") return sameTopicQuestion(c.proposed, c.topics);
  return linkQuestions(c.source, c.candidates, STARTER_RELATION_TYPES);
}

async function decide(c: DecideCase, ctx: ScoreContext<"decide">): Promise<Outcome> {
  const { state, questions } = decideQuestions(c);
  let answers: Awaited<ReturnType<Models["decide"]>>;
  try {
    answers = await ctx.models.decide(state, questions, "standard");
  } catch (error) {
    return failed(error);
  }
  const wrong: string[] = [];
  // How the app would use the answers: it takes those at or over their threshold and asks the
  // generative model about the rest (`cascade`). Counted by kind, so a run can add them up.
  const counts: Record<string, number> = {};
  const count = (name: string, by = 1) => {
    counts[name] = (counts[name] ?? 0) + by;
  };
  const right = Object.entries(c.expected).map(([name, expected]) => {
    const answer = answers[name];
    const correct = answer !== undefined && answer.value === expected;
    if (!correct) wrong.push(`${name}: expected ${String(expected)}, got ${String(answer?.value)}`);
    const kind = questionKind(name);
    count(`asked.${kind}`);
    if (answer && answer.confidence >= thresholdOf(name)) {
      count(`sure.${kind}`);
      count(`right.${kind}`, correct ? 1 : 0);
    }
    return correct ? 1 : 0;
  });
  const accuracy = mean(right);
  return ok(
    accuracy,
    { accuracy, ...counts },
    JSON.stringify(answers),
    wrong.length ? wrong.join("; ") : null,
  );
}

// ---------------------------------------------------------------------------------------------

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
    na += (a[i] ?? 0) ** 2;
    nb += (b[i] ?? 0) ** 2;
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

/** The documents' vectors for one model, 16 a request. */
export async function embedDocuments(
  models: Models,
  documents: { id: string; text: string }[],
): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let i = 0; i < documents.length; i += 16)
    vectors.push(
      ...(await models.embed(
        documents.slice(i, i + 16).map((d) => d.text),
        "standard",
      )),
    );
  return vectors;
}

async function embed(c: EmbedCase, ctx: ScoreContext<"embed">): Promise<Outcome> {
  const documents = ctx.shared.documents;
  if (ctx.documentVectors === null)
    return failed(new Unavailable("the provider did not answer for the documents"));
  if (!ctx.documentVectors) return failed(new Error("the documents could not be embedded"));
  let query: number[];
  try {
    query = (await ctx.models.embed([c.text], "standard", "query"))[0] as number[];
  } catch (error) {
    return failed(error);
  }
  const ranked = documents
    .map((d, i) => ({ id: d.id, similarity: cosine(query, ctx.documentVectors?.[i] ?? []) }))
    .sort((a, b) => b.similarity - a.similarity);
  const floor = ctx.models.queryMinSimilarity;
  const highest = ranked[0]?.similarity ?? 0;
  const top = ranked
    .slice(0, 5)
    .map((r) => `${r.id} ${round(r.similarity)}`)
    .join("\n");
  // A question with no answer here is right when nothing reaches the floor, as search shows it.
  if (!c.relevant.length)
    return ok(
      highest < floor ? 1 : 0,
      { "empty@floor": highest < floor ? 1 : 0, "similarity.other.max": highest },
      top,
      highest < floor ? null : `nothing answers it, and ${ranked[0]?.id} reaches ${floor}`,
    );
  const first = ranked.findIndex((r) => c.relevant.includes(r.id));
  const rr = first >= 0 ? 1 / (first + 1) : 0;
  const relevant = ranked.filter((r) => c.relevant.includes(r.id)).map((r) => r.similarity);
  const other = ranked.filter((r) => !c.relevant.includes(r.id)).map((r) => r.similarity);
  return ok(
    rr,
    {
      rr,
      "recall@1": first === 0 ? 1 : 0,
      "recall@3": first >= 0 && first < 3 ? 1 : 0,
      // Whether search would show it at all.
      "found@floor": (ranked[first]?.similarity ?? -1) >= floor ? 1 : 0,
      // For the run's cut-off suggestion: the lowest relevant and the highest other similarity.
      "similarity.relevant.min": relevant.length ? Math.min(...relevant) : 0,
      "similarity.other.max": other.length ? Math.max(...other) : 0,
    },
    top,
    first === 0 ? null : `first relevant at rank ${first + 1}, top was ${ranked[0]?.id}`,
  );
}

// ---------------------------------------------------------------------------------------------

/** A line that tells the reader who they are, which the app's prompt forbids (decision 1843). */
const WHO_YOU_ARE = /^(?:as|for|being|since you're|since you are|because you(?:'re| are)) an?\b/i;

/** Common English words: renditions are written in English whatever the item's language (decision 550). */
const ENGLISH_WORDS = new Set(
  "the a an of to and in is are for on with that this it as by from or be can you your how what its not".split(
    " ",
  ),
);

/** Whether a text reads as English: enough of its words are common English ones. */
export function looksEnglish(text: string): boolean {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length < 4) return true;
  return words.filter((w) => ENGLISH_WORDS.has(w)).length / words.length >= 0.12;
}

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** Share of the renditions within the prompt's word limits, with a fifth to spare. */
export function brevity(summary: string, keyPoints: string[], why: string): number {
  const within = [
    wordCount(summary) <= SUMMARY_WORDS * 1.2,
    wordCount(why) <= WHY_WORDS * 1.2,
    ...keyPoints.map((p) => wordCount(p) <= KEY_POINT_WORDS * 1.2),
  ];
  return within.filter(Boolean).length / within.length;
}

async function summarise(c: SummariseCase, ctx: ScoreContext<"summarise">): Promise<Outcome> {
  const input = {
    ...c.item,
    site: new URL(c.item.url).hostname,
    typeSettled: true,
    language: null,
    sections: [...c.item.text.matchAll(/^#{1,6}\s/gm)].map((m) => m.index),
  };
  const near = [
    ...(c.owner.near ?? []),
    ...c.owner.recent.map((title) => `A saved item: “${title}”`),
  ];
  let text = "";
  /** What a failed case shows, when that is more than `text`. */
  let shown: string | undefined;
  let parsed: Renditions;
  try {
    // Two calls, as the app makes them (decision 1003): the item's own part, which the app keeps
    // once for a public page, and the owner's line.
    text = await ctx.models.chat("summarise", gistMessages(input), "standard", {
      maxTokens: GIST_TOKENS,
      whole: true,
    });
    const gist = Gist.parse(parseJsonReply(text, { lists: RENDITION_LISTS }));
    // A case that fails on the second reply shows both; `text` stays the first, whose key
    // points are counted below.
    const second = await ctx.models.chat(
      "summarise",
      whyMessages(input, gist, { near }),
      "standard",
      {
        maxTokens: WHY_TOKENS,
        whole: true,
      },
    );
    shown = `${text}\n---\n${second}`;
    const why = Why.parse(parseJsonReply(second));
    parsed = { ...gist, ...why };
  } catch (error) {
    return failed(error, shown ?? text);
  }
  const rendered = `${parsed.summary}\n${parsed.keyPoints.join("\n")}`;
  // Counted on the reply as given: the app keeps at most five.
  const given =
    (parseJsonReply(text, { lists: RENDITION_LISTS }) as { keyPoints?: unknown[] }).keyPoints
      ?.length ?? 0;
  const why = parsed.whyItMatters.replace(/[‘’]/g, "'");
  const names = (phrases: string[]) =>
    phrases.filter((p) => why.toLowerCase().includes(p.toLowerCase()));
  const { ties, untied } = c.expect;
  const forced = names(untied ?? []);
  const parts: Record<string, number> = {
    valid: 1,
    language: (parsed.language ?? "").toLowerCase().startsWith(c.expect.language.toLowerCase())
      ? 1
      : 0,
    english: looksEnglish(`${rendered}\n${parsed.whyItMatters}`) ? 1 : 0,
    keyPoints: given >= 3 && given <= MAX_KEY_POINTS ? 1 : 0,
    brief: brevity(parsed.summary, parsed.keyPoints, parsed.whyItMatters),
    plain: WHO_YOU_ARE.test(why) ? 0 : 1,
    ...(ties ? { tied: names(ties).length ? 1 : 0 } : {}),
    ...(untied ? { unforced: forced.length ? 0 : 1 } : {}),
  };
  const covered = coverage(rendered, c.expect.mentions);
  if (c.expect.mentions.length) parts.coverage = covered.share;
  const checks = mean(Object.values(parts));
  const output = [
    parsed.summary,
    "",
    ...parsed.keyPoints.map((p) => `- ${p}`),
    "",
    `Why it matters: ${parsed.whyItMatters}`,
    `Language: ${parsed.language}`,
  ].join("\n");
  const notes = [
    parts.language ? null : `language ${parsed.language}, expected ${c.expect.language}`,
    parts.english ? null : "not written in English",
    parts.keyPoints ? null : `${given} key points`,
    parts.brief === 1 ? null : "longer than the word limits",
    parts.plain ? null : "why it matters says who the reader is",
    parts.tied === 0 ? `why it matters does not name ${ties?.join(" or ")}` : null,
    forced.length ? `why it matters is tied to ${forced.join(", ")} by force` : null,
    missingNote(covered.missing),
  ].filter(Boolean);
  return judged(
    ctx,
    "summarise",
    `Title: ${c.item.title}\n\n${c.item.text}`,
    output,
    checks,
    parts,
    notes.join("; ") || null,
  );
}

/**
 * Half checks, half judge; without a judge the checks alone. So too when the judge gave no verdict:
 * the case then has none, and is left out of every judged mean (`compare.ts`).
 */
async function judged<W extends BenchWorkload>(
  ctx: ScoreContext<W>,
  workload: JudgedWorkload,
  reference: string,
  output: string,
  checks: number,
  parts: Record<string, number>,
  note: string | null,
  weight = 0.5,
): Promise<Outcome> {
  if (!ctx.judge) return ok(checks, { ...parts, checks }, output, note);
  let verdict: Verdict;
  try {
    verdict = await ctx.judge(workload, reference, output);
  } catch (error) {
    if (error instanceof BudgetRefused) throw error;
    return ok(
      checks,
      { ...parts, checks },
      output,
      [note, `no verdict: ${reason(error)}`].filter(Boolean).join("; "),
    );
  }
  const score = (1 - weight) * checks + weight * verdict.score;
  return ok(
    score,
    { ...parts, checks, judge: verdict.score },
    output,
    [note, verdict.reason].filter(Boolean).join("; ") || null,
    verdict,
  );
}

// ---------------------------------------------------------------------------------------------

/**
 * The pair as the app links it (`proposeLinks`): the decision model in use first, this model for
 * what it is not sure of and for the explanation, and a link only when its quotes are really
 * there. So the score is of the two models together.
 */
async function throughCascade(
  c: RelateCase,
  ctx: ScoreContext<"relate">,
  source: LinkSource,
  target: LinkCandidate,
): Promise<Outcome> {
  let link: Awaited<ReturnType<typeof proposeLinks>>["links"][number] | undefined;
  try {
    link = (await proposeLinks(ctx.models, source, [target], ctx.shared.relationTypes)).links[0];
  } catch (error) {
    return failed(error);
  }
  const got = link?.relationType ?? "no link";
  const found = link?.relationType ?? null;
  const right = found === c.relation || (c.accepts?.includes(found) ?? false);
  return ok(
    // A link of the wrong kind between passages that are related is half right.
    right ? 1 : link && c.relation !== null ? 0.5 : 0,
    { classification: right ? 1 : 0, escalated: link?.decidedBy === "generative" ? 1 : 0 },
    link ? `${got}\n${link.explanation}` : got,
    right ? null : `expected ${c.relation ?? "no link"}, got ${got}`,
  );
}

async function relate(c: RelateCase, ctx: ScoreContext<"relate">): Promise<Outcome> {
  const relationTypes = ctx.shared.relationTypes;
  const source: LinkSource = { quote: c.a, note: null, itemTitle: null };
  const target: LinkCandidate = { kind: "highlight", id: c.id, title: null, text: c.b };
  if (ctx.cascade) return throughCascade(c, ctx, source, target);
  const { state, questions } = linkQuestions(source, [target], relationTypes);
  let reply: Record<string, { answer: unknown } | undefined>;
  let text = "";
  try {
    text = await ctx.models.chat("relate", escalationMessages(state, questions), "standard", {
      maxTokens: escalationTokens(Object.keys(questions).length),
      whole: true,
    });
    reply = parseJsonReply(text) as Record<string, { answer: unknown }>;
  } catch (error) {
    return failed(error, text);
  }
  const related = reply.related_0?.answer === true || reply.related_0?.answer === "true";
  const relation = reply.relation_0?.answer;
  const found = related ? String(relation) : null;
  const correct = found === c.relation || (c.accepts?.includes(found) ?? false);
  const got = related ? String(relation) : "no link";
  if (c.relation === null)
    return ok(
      correct ? 1 : 0,
      { classification: correct ? 1 : 0 },
      got,
      correct ? null : `expected no link, got ${got}`,
    );
  let explanation = "";
  let quotes = 0;
  let sentence = 0;
  try {
    const entry = parseExplanations(
      await ctx.models.chatJson(
        "relate",
        explainMessages(source, [{ pair: 0, relation: c.relation, target }], relationTypes),
        "standard",
        { maxTokens: explanationTokens(1) },
      ),
    ).links.find((l) => l.pair === 0);
    if (entry) {
      explanation = entry.explanation;
      quotes = findQuote(entry.sourceQuote, c.a) && findQuote(entry.targetQuote, c.b) ? 1 : 0;
      sentence =
        entry.explanation
          .trim()
          .split(/(?<=[.!?])\s+/)
          .filter(Boolean).length === 1 && !namesByLabel(entry.explanation, `${c.a}\n${c.b}`)
          ? 1
          : 0;
    }
  } catch (error) {
    if (error instanceof BudgetRefused) throw error;
    explanation = `(no explanation: ${reason(error)})`;
  }
  const classification = correct ? 1 : 0;
  // Weights as before (decision 243's set): classification 0.4, quotes 0.3, one sentence 0.1,
  // scaled to this case's 0.8.
  const score = (0.4 * classification + 0.3 * quotes + 0.1 * sentence) / 0.8;
  const notes = [
    correct ? null : `expected ${c.relation}, got ${got}`,
    quotes ? null : "evidence quotes not found in the passages",
  ].filter(Boolean);
  return ok(
    score,
    { classification, quotes, sentence },
    `${got}\n${explanation}`,
    notes.join("; ") || null,
  );
}

// ---------------------------------------------------------------------------------------------

async function repair(c: RepairCase, ctx: ScoreContext<"repair">): Promise<Outcome> {
  let text = "";
  try {
    text = await ctx.models.chat(
      "repair",
      [
        { role: "system", content: REPAIR_PROMPT },
        { role: "user", content: `URL: ${c.url}\n\n${c.html}` },
      ],
      "standard",
      { maxTokens: REPAIR_MAX_TOKENS },
    );
  } catch (error) {
    return failed(error);
  }
  const { share, missing } = coverage(text, c.anchors);
  return ok(share, { anchors: share }, text, missingNote(missing));
}

// ---------------------------------------------------------------------------------------------

async function watch(c: WatchCase, ctx: ScoreContext<"watch">): Promise<Outcome> {
  let heard: Awaited<ReturnType<typeof watchTranscript>>;
  try {
    heard = await watchTranscript(ctx.models, c.url, "standard");
  } catch (error) {
    return failed(error);
  }
  const text = heard.cues.map((q) => q.text).join(" ");
  const { share, missing } = coverage(text, c.mentions);
  // How far into the talk the transcript goes. A tenth of a talk may be applause and credits.
  const end = Math.max(0, ...heard.cues.map((q) => q.end));
  const reach = c.seconds ? Math.min(1, end / (0.9 * c.seconds)) : null;
  // The phrases of a talk fall where they fall, so a transcript that stops early can hold them
  // all: the score is of the phrases in the part of the talk that was written down.
  return ok(
    share * (reach ?? 1) * (heard.partial && reach === null ? 0.5 : 1),
    { mentions: share, ...(reach === null ? {} : { reach }), whole: heard.partial ? 0 : 1 },
    text,
    [
      reach !== null && reach < 1 ? `stops ${Math.round(reach * 90)}% into the talk` : null,
      heard.partial ? "the reply broke off" : null,
      missingNote(missing),
    ]
      .filter(Boolean)
      .join("; ") || null,
  );
}

/** Word error rate: word-level edit distance over the reference's length. */
export function wordErrorRate(reference: string, hypothesis: string): number {
  const words = (text: string) =>
    text
      .toLowerCase()
      .normalize("NFKC")
      .split(/[^\p{L}\p{N}']+/u)
      .filter(Boolean);
  const ref = words(reference);
  const hyp = words(hypothesis);
  if (!ref.length) return hyp.length ? 1 : 0;
  let previous = Array.from({ length: hyp.length + 1 }, (_, j) => j);
  for (let i = 1; i <= ref.length; i++) {
    const row = [i];
    for (let j = 1; j <= hyp.length; j++)
      row[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (ref[i - 1] === hyp[j - 1] ? 0 : 1),
      );
    previous = row;
  }
  return (previous[hyp.length] ?? 0) / ref.length;
}

const HEARD_BYTES = 1_048_576;

async function transcribe(c: TranscribeCase, ctx: ScoreContext<"transcribe">): Promise<Outcome> {
  let audio: Uint8Array;
  try {
    audio = await ctx.media.audio(c);
  } catch (error) {
    return failed(error instanceof Unavailable ? error : new Unavailable(reason(error)));
  }
  let text = "";
  try {
    // Every model hears the same, whatever the app gives it in one piece (decision 1990).
    const piece = audio.subarray(0, Math.min(ctx.models.transcribeChunkBytes, HEARD_BYTES));
    const result = await ctx.models.transcribe(
      piece,
      "standard",
      c.kind === "spoken" ? { language: c.language } : {},
    );
    text = result.cues.map((q) => q.text).join(" ");
  } catch (error) {
    return failed(error);
  }
  if (c.kind === "recording") {
    const { share, missing } = coverage(text, c.mentions);
    return ok(share, { mentions: share }, text, missingNote(missing));
  }
  const wer = wordErrorRate(c.text, text);
  const score = Math.max(0, 1 - wer);
  return ok(score, { wer }, text, wer > 0 ? `word error rate ${round(wer)}` : null);
}

// ---------------------------------------------------------------------------------------------

/** What the app asks the describe workload (apps/api/src/media-captures.ts), with the page's title only. */
async function describe(c: DescribeCase, ctx: ScoreContext<"describe">): Promise<Outcome> {
  let image: { mediaType: string; data: Uint8Array };
  try {
    image = await ctx.media.image(c);
  } catch (error) {
    return failed(error instanceof Unavailable ? error : new Unavailable(reason(error)));
  }
  let text = "";
  try {
    text = await ctx.models.describe(
      image,
      DESCRIBE_INSTRUCTIONS,
      `Captured from: ${c.pageTitle}`,
      "standard",
    );
  } catch (error) {
    return failed(error);
  }
  const { share, missing } = coverage(text, c.keywords);
  return judged(
    ctx,
    "describe",
    `Page: ${c.pageTitle}\nThe image's caption on the page: ${c.caption}`,
    text,
    share,
    { keywords: share },
    missingNote(missing),
  );
}

// ---------------------------------------------------------------------------------------------

/** An address compared without scheme, `www.`, query, fragment or a trailing slash. */
export function comparableUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "").replace(/\.html?$/, "")}`.toLowerCase();
  } catch {
    return url.toLowerCase();
  }
}

async function websearch(c: WebSearchCase, ctx: ScoreContext<"websearch">): Promise<Outcome> {
  let results: Awaited<ReturnType<Models["webSearch"]>>;
  try {
    results = await ctx.models.webSearch(c.query, "standard");
  } catch (error) {
    return failed(error);
  }
  const list = results.map((r) => `${r.title}\n${r.url}`).join("\n\n");
  const hostOf = (url: string) => comparableUrl(url).split("/")[0] ?? "";
  if (c.sites) {
    // A subject has no one right page: two good sites among the results are enough.
    const found = c.sites.filter((site) =>
      results.some((r) => hostOf(r.url) === site || hostOf(r.url).endsWith(`.${site}`)),
    ).length;
    const score = Math.min(1, found / Math.min(2, c.sites.length));
    return ok(score, { sites: found }, list, found ? null : "none of the sites that answer it");
  }
  const expected = comparableUrl(c.expectUrl ?? "");
  const host = expected.split("/")[0];
  const rank = results.findIndex((r) => comparableUrl(r.url) === expected);
  const site = results.some((r) => comparableUrl(r.url).split("/")[0] === host);
  const score = rank >= 0 ? 1 : site ? 0.5 : 0;
  return ok(
    score,
    { found: rank >= 0 ? 1 : 0, site: site ? 1 : 0 },
    list,
    rank >= 0
      ? null
      : site
        ? "only another page of the site"
        : `${c.expectUrl} not among ${results.length} results`,
  );
}

// ---------------------------------------------------------------------------------------------

/** Tokens a closed-book answer may take: the questions ask for a sentence or two. */
export const SHELF_ANSWER_TOKENS = 800;

/**
 * A question with the whole shelf in the prompt and no tools: a quick check that a model answers
 * from what it is given. It is not the Librarian, whose prompt, tools and runs are the app's (#1056).
 */
export function agentMessages(
  shelf: { id: string; title: string; text: string }[],
  question: string,
) {
  const books = shelf.map((item) => `[${item.id}] ${item.title}\n${item.text}`).join("\n\n");
  return [
    {
      role: "system" as const,
      content: `You are the Librarian of the owner's personal library. Answer from the library only, citing items as [id] after each claim. If the library does not say, say so.\n\nThe library:\n${books}`,
    },
    { role: "user" as const, content: question },
  ];
}

async function agent(c: AgentCase, ctx: ScoreContext<"agent">): Promise<Outcome> {
  const shelf = ctx.shared.shelf;
  let text = "";
  try {
    text = await ctx.models.chat("agent", agentMessages(shelf, c.question), "standard", {
      maxTokens: SHELF_ANSWER_TOKENS,
    });
  } catch (error) {
    return failed(error);
  }
  const cited = new Set([...text.matchAll(/\[(i\d+)\]/g)].map((m) => m[1]));
  const citations = c.cite.length
    ? c.cite.filter((id) => cited.has(id)).length / c.cite.length -
      // Citing items that do not answer the question costs as much as missing one.
      [...cited].filter((id) => id && !c.cite.includes(id)).length / Math.max(c.cite.length, 1) / 2
    : cited.size === 0
      ? 1
      : 0;
  const { share, missing } = coverage(text, c.mentions);
  const checks = Math.max(0, (0.4 * Math.max(0, citations) + 0.3 * share) / 0.7);
  const reference = `Question: ${c.question}\n\nThe shelf:\n${shelf.map((i) => `[${i.id}] ${i.title}: ${i.text}`).join("\n")}`;
  return judged(
    ctx,
    "agent",
    reference,
    text,
    checks,
    { citations: Math.max(0, citations), mentions: share },
    [
      Math.max(0, citations) < 1
        ? `cited ${[...cited].join(", ") || "nothing"}, expected ${c.cite.join(", ") || "nothing"}`
        : null,
      missingNote(missing),
    ]
      .filter(Boolean)
      .join("; ") || null,
    0.3,
  );
}

// ---------------------------------------------------------------------------------------------

/** Days a page's date may be off the feed's: a page shows a day in the site's own time zone. */
const DATE_SLACK_MS = 36 * 3_600_000;

/**
 * What a recipe found against the entries that are known. Where they come from the site's own feed,
 * one below the last of them is not held against the recipe: the page may simply list older pieces
 * than the feed. Where the whole list is known, everything else is: a footer's links are no entries.
 */
export function recipeParts(
  found: PageEntry[],
  { known, whole }: Pick<RecipeCase, "known" | "whole">,
) {
  const wanted = new Map(known.map((k) => [comparableUrl(k.url), k]));
  const pairs = found.map((entry) => ({ entry, known: wanted.get(comparableUrl(entry.url)) }));
  const hits = pairs.filter((p) => p.known);
  const last = pairs.reduce((at, p, i) => (p.known ? i : at), -1);
  const share = (ok: (p: (typeof hits)[number]) => boolean) =>
    hits.length ? hits.filter(ok).length / hits.length : 0;
  return {
    found: known.length ? Math.min(1, hits.length / known.length) : 0,
    clean: last < 0 ? 0 : hits.length / (whole ? found.length : last + 1),
    titles: share((p) => normaliseText(p.entry.title) === normaliseText(p.known?.title ?? "")),
    dates: share(
      (p) =>
        p.entry.published !== null &&
        typeof p.known?.published === "number" &&
        Math.abs(p.entry.published - p.known.published) <= DATE_SLACK_MS,
    ),
  };
}

/**
 * Half on the entries found, a fifth on finding nothing else, the rest on their titles. Where the
 * page is known to show dates, a tenth of it all is theirs, off the entries and the titles; a feed
 * does not say what its page shows, so there they are reported and not scored.
 */
export function recipeScore(
  parts: ReturnType<typeof recipeParts>,
  { known, whole }: Pick<RecipeCase, "known" | "whole">,
): number {
  return whole && known.some((entry) => entry.published !== null)
    ? 0.45 * parts.found + 0.2 * parts.clean + 0.25 * parts.titles + 0.1 * parts.dates
    : 0.5 * parts.found + 0.2 * parts.clean + 0.3 * parts.titles;
}

/** A page with no list: right is the answer that says so, or a recipe the app makes no feed of. */
function noList(reply: unknown, c: RecipeCase, text: string): Outcome {
  const says = typeof reply === "object" && reply !== null && "entry" in reply && !reply.entry;
  const written = readRecipe(reply);
  if (!says && !written) throw new Error("the reply is no recipe");
  const found = written ? runRecipe(c.html, c.url, written).length : 0;
  const right = found < MIN_PAGE_ENTRIES ? 1 : 0;
  return ok(
    right,
    { none: right },
    text,
    right ? null : `found ${found} entries on a page that lists none`,
  );
}

async function recipe(c: RecipeCase, ctx: ScoreContext<"recipe">): Promise<Outcome> {
  let text = "";
  let found: PageEntry[];
  try {
    text = await ctx.models.chat("recipe", recipeMessages(c.url, c.outline), "standard", {
      maxTokens: RECIPE_MAX_TOKENS,
      whole: true,
    });
    const reply = parseJsonReply(text);
    if (c.whole && !c.known.length) return noList(reply, c, text);
    const written = readRecipe(reply);
    if (!written) throw new Error("the reply is no recipe");
    found = runRecipe(c.html, c.url, written);
  } catch (error) {
    return failed(error, text);
  }
  const parts = recipeParts(found, c);
  return ok(
    recipeScore(parts, c),
    parts,
    `${text}\n\n${found
      .slice(0, 10)
      .map((e) => `${e.title}\n${e.url}`)
      .join("\n")}`,
    parts.found < 1
      ? `found ${Math.round(parts.found * c.known.length)} of ${c.known.length} known entries`
      : null,
  );
}

// ---------------------------------------------------------------------------------------------

type Scorer<W extends BenchWorkload> = (c: CaseOf[W], ctx: ScoreContext<W>) => Promise<Outcome>;

const SCORERS: { [W in BenchWorkload]: Scorer<W> } = {
  decide,
  embed,
  summarise,
  relate,
  repair,
  watch,
  transcribe,
  describe,
  websearch,
  agent,
  recipe,
};

/** Runs and scores one case. Throws only `BudgetRefused`. */
export function scoreCase<W extends BenchWorkload>(
  workload: W,
  c: CaseOf[W],
  ctx: ScoreContext<W>,
): Promise<Outcome> {
  return (SCORERS[workload] as Scorer<W>)(c, ctx);
}

/** The workloads a judge marks. */
export const JUDGED: readonly BenchWorkload[] = ["summarise", "describe", "agent"];

export function hasScorer(workload: string): workload is BenchWorkload {
  return workload in SCORERS;
}
