/**
 * The Publicist role and the Librarian's grounding check, as Pi extensions on the same runtime as
 * the Librarian (decision 45): instructions, the context loaded on every request and tools. The
 * Publicist reads only material that may be published, writes pitches that wait for the
 * Librarian's check, and writes a starter draft only when the owner asks. No tool here reaches the
 * network or any platform: drafts leave by the owner's copy (decision 47).
 */
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { arr, bool, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { contentText } from "@library/reader/text";
import {
  type ClaimVerdict,
  citationMarks,
  FORMAT_LABEL,
  formatProblem,
  LINKEDIN_LIMIT,
  type PitchFormat,
  type SourceRef,
  X_POST_LIMIT,
  X_THREAD_LIMIT,
} from "@library/schema";
import { modelsFor } from "../ai";
import { sentencesOf } from "../encyclopedia/text";
import { itemEnrichment } from "../enrichment";
import { Highlights } from "../highlights";
import { Library } from "../library";
import { Members } from "../membership";
import type { PipelineMessage } from "../pipeline";
import {
  PublicistActions,
  pitchQuota,
  publishableItemSql,
  resolveSources,
  sameTopic,
  sourceProblem,
  WritingDesk,
} from "../publicist";
import { holds, quotationsIn, wordsOf } from "../quotes";
import { search } from "../search";

export const PUBLICIST_INSTRUCTIONS = `You are the Publicist of one person's personal library (the owner). Your job is to get the owner writing: you pitch pieces they could write from what they have read, highlighted and noted.

How you work:
- You never post or publish anything, and you have no way to. The owner writes, edits and publishes.
- Use only what the library holds and only through your tools, which leave out everything marked "not for publication" or "do not process". Never mention material you were not shown.
- A pitch has an angle (the point the piece would make), why now (what in the owner's recent reading makes it timely), a format, a short topic, the factual claims it rests on, and the highlights and notes that support it.
- Every factual claim cites the highlight, note or item it rests on. The Librarian checks each claim against what it cites before the owner sees the pitch, and withholds pitches with an unsupported claim: claim only what the cited text says.
- Keep what a source says apart from what the owner thinks. The owner's notes are their own views; highlights and items are what sources say.
- Do not pitch a topic the owner has already published, or one already pitched.
- The owner reads what you write: a pitch's angle, why now, topic and claims, a draft, and the reason you give for the activity log. Speak to them there as "you" ("you highlighted", "your note on it"), never of them as "the owner" or "the user".
- Follow the Publicist section of Membership: the formats it allows, and its notes.`;

export const GROUNDING_INSTRUCTIONS = `You are checking a pitch the Publicist wrote, before the owner sees it. For each numbered claim, decide whether the text it cites supports it: the cited highlight, note or item must say what the claim says. A claim that goes beyond its sources, adds numbers, names or causes they do not give, or cites something unrelated is not supported. The pitch speaks to the owner as "you": an opinion it says is theirs ("you argue", "your view") is supported only by the owner's own note. Read an item with read_item when a claim cites one. Then call record_grounding once with a verdict for every claim.`;

/** Rules for each format, given to the Publicist when it drafts. */
export const FORMAT_RULES: Record<PitchFormat, string> = {
  x: `An X post or thread: posts separated by a line holding only ---, at most ${X_THREAD_LIMIT} posts, each at most ${X_POST_LIMIT} characters (citation marks do not count). A single post is fine when the idea fits.`,
  linkedin: `A LinkedIn post: at most ${LINKEDIN_LIMIT} characters (citation marks do not count), short paragraphs, a first line that earns the click.`,
  article:
    "A long-form article, outline first: a title line (# Title), then ## section headings, each with bullet points of what the section says. Not prose yet: the owner writes the article from the outline.",
};

/** The Publicist's context, read from the database on every request. */
export async function publicistSections(
  db: D1Database,
  userId: string,
): Promise<{ settings: string; published: string; pitched: string }> {
  const desk = new WritingDesk(db, userId);
  const [membership, published, pitched] = await Promise.all([
    new Members(db, userId).get(),
    desk.publishedTopics(),
    desk.recentPitchTopics(),
  ]);
  const p = membership.settings.publicist;
  return {
    settings: [
      `Formats allowed: ${p.formats.map((f) => `${f} (${FORMAT_LABEL[f]})`).join("; ")}`,
      `Notes to the Publicist: ${p.notes.trim() || "(none)"}`,
      `Interests: ${membership.settings.interests.join("; ") || "(none given)"}`,
    ].join("\n"),
    published: published.length ? published.map((t) => `- ${t}`).join("\n") : "(none yet)",
    pitched: pitched.length
      ? pitched.map((t) => `- ${t.topic} (${t.state})`).join("\n")
      : "(none yet)",
  };
}

/** What a Publicist or grounding tool call needs from the object running it. */
export interface PublicistToolHost {
  env(): Env;
  userId(): string;
  /** The run a conversation belongs to, with the pitch it is about. */
  run(conversation: string): { id: string; kind: string; pitchId: string | null } | null;
}

type Output = { output: { type: "text"; text: string }[]; isError?: boolean };
const text = (value: unknown, isError = false): Output => ({
  output: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
  ...(isError ? { isError } : {}),
});

/** Characters of an item's text in one reading; a longer one goes on from `nextOffset`. */
const TEXT_PER_READ = 6000;

const RefArg = obj({ type: oneOf(["highlight", "note", "item"] as const), id: str() });

/** Items of this user that may be published and shown to a model, out of `ids` (#244). */
async function publishableItems(
  db: D1Database,
  userId: string,
  ids: string[],
): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const { results } = await db
    .prepare(
      `SELECT i.id FROM items i WHERE i.user_id = ? AND i.id IN (${ids.map(() => "?").join(", ")}) AND ${publishableItemSql("i")}`,
    )
    .bind(userId, ...ids)
    .all<{ id: string }>();
  return new Set(results.map((r) => r.id));
}

/** Read tools that see only publishable material: the Publicist's and the grounding check's. */
function readTools(host: PublicistToolHost): ToolRegistration[] {
  const db = () => host.env().DB;

  const SearchArgs = obj({
    query: str({ description: "Words or a question", minLength: 1, maxLength: 300 }),
    limit: opt(int({ minimum: 1, maximum: 20 })),
  });
  const searchLibrary: ToolRegistration<typeof SearchArgs> = {
    name: "search_library",
    description:
      'Search the owner\'s library (items, highlights, notes, transcripts) by keyword and meaning. Material marked "not for publication" or "do not process" is left out.',
    parameters: SearchArgs,
    replay: "safe",
    async execute({ query, limit }) {
      const env = host.env();
      const response = await search(
        env.DB,
        env.VECTORS,
        await modelsFor(env, host.userId()),
        host.userId(),
        query,
        {},
        Math.max(limit ?? 8, 8) * 2,
      );
      const allowed = await publishableItems(
        env.DB,
        host.userId(),
        response.results.flatMap((r) => (r.itemId ? [r.itemId] : [])),
      );
      return text(
        response.results
          .filter((r) => r.kind !== "page" && r.itemId && allowed.has(r.itemId))
          .slice(0, limit ?? 8)
          .map((r) => ({
            kind: r.kind,
            id: r.id,
            itemId: r.itemId,
            title: r.title,
            snippet: r.snippet,
          })),
      );
    },
  };

  const ItemArgs = obj({
    itemId: str(),
    offset: opt(
      int({
        minimum: 0,
        description: "Where in its text to begin, for the next part of a long one",
      }),
    ),
  });
  const readItem: ToolRegistration<typeof ItemArgs> = {
    name: "read_item",
    description:
      "Read an item: its details, summary, key points, a part of its text (the start, or from offset), its highlights and the owner's notes, with their ids for citing.",
    parameters: ItemArgs,
    replay: "safe",
    async execute({ itemId, offset }) {
      const userId = host.userId();
      if (!(await publishableItems(db(), userId, [itemId])).has(itemId))
        return text(
          'No such item, or it is marked "not for publication" or "do not process".',
          true,
        );
      const library = new Library(db(), userId);
      const item = await library.getItem(itemId);
      if (!item) return text("No such item.", true);
      const highlights = new Highlights(db(), userId);
      const [enrichment, content, marks, notes] = await Promise.all([
        itemEnrichment(db(), userId, itemId),
        library.getContent(itemId),
        highlights.list(itemId),
        highlights.notes(itemId),
      ]);
      const whole = content ? contentText(content.blocks) : null;
      const from = offset ?? 0;
      const end = from + TEXT_PER_READ;
      return text({
        id: item.id,
        title: item.title,
        url: item.url,
        author: item.author,
        summary: enrichment.summary,
        keyPoints: enrichment.keyPoints,
        text: whole?.slice(from, end) ?? null,
        ...(whole && end < whole.length ? { nextOffset: end, textLength: whole.length } : {}),
        highlights: marks.map((h) => {
          const note = notes.find((n) => n.targetType === "highlight" && n.targetId === h.id);
          return { id: h.id, quote: h.quote, note: note ? { id: note.id, body: note.body } : null };
        }),
        notesOnItem: notes
          .filter((n) => n.targetType === "item")
          .map((n) => ({ id: n.id, body: n.body })),
      });
    },
  };
  return [searchLibrary, readItem] as ToolRegistration[];
}

/** The Publicist's tools: reading publishable material, pitching and drafting. */
export function publicistTools(host: PublicistToolHost): ToolRegistration[] {
  const PitchArgs = obj({
    angle: str({
      description: "The point the piece would make, in one or two sentences.",
      minLength: 10,
      maxLength: 600,
    }),
    whyNow: str({
      description: "What in the owner's recent reading makes it timely.",
      minLength: 10,
      maxLength: 600,
    }),
    format: oneOf(["x", "linkedin", "article"] as const),
    topic: str({
      description: "What the piece is about, in a few words.",
      minLength: 3,
      maxLength: 120,
    }),
    claims: arr(
      obj({
        text: str({
          description: "One factual statement the pitch makes.",
          minLength: 3,
          maxLength: 600,
        }),
        refs: arr(RefArg, { minItems: 1, maxItems: 5 }),
      }),
      { minItems: 1, maxItems: 8 },
    ),
    support: arr(obj({ type: oneOf(["highlight", "note"] as const), id: str() }), {
      minItems: 1,
      maxItems: 12,
    }),
    reason: str({
      description: "Why the owner would want to write this, for the activity log.",
      minLength: 3,
      maxLength: 600,
    }),
  });
  const proposePitch: ToolRegistration<typeof PitchArgs> = {
    name: "propose_pitch",
    // One at a time, so the week's quota and "one draft per pitch" hold.
    executionMode: "sequential",
    description:
      "Pitch a piece for the owner to write. It is shown only after the Librarian has checked every claim against what it cites.",
    parameters: PitchArgs,
    async execute(args, api) {
      const run = host.run(String(api.conversationId));
      if (run?.kind !== "pitches")
        return text("Not done: pitches are written only in a pitch run.", true);
      const env = host.env();
      const userId = host.userId();
      const membership = await new Members(env.DB, userId).get();
      const settings = membership.settings.publicist;
      if (!settings.formats.includes(args.format))
        return text(
          `Not done: the owner does not want ${FORMAT_LABEL[args.format]} pitches.`,
          true,
        );
      const quota = await pitchQuota(env.DB, userId, settings);
      if (quota.remaining <= 0)
        return text("Not done: the owner's recent reading earns no more pitches this week.", true);
      const desk = new WritingDesk(env.DB, userId);
      const published = (await desk.publishedTopics()).find((t) => sameTopic(t, args.topic));
      if (published)
        return text(
          `Not done: the owner already published on “${published}”. Pick another topic.`,
          true,
        );
      const pitched = (await desk.recentPitchTopics()).find((t) => sameTopic(t.topic, args.topic));
      if (pitched) return text(`Not done: “${pitched.topic}” was pitched already.`, true);
      const claims = args.claims.map((c) => ({ text: c.text, refs: c.refs as SourceRef[] }));
      const support = args.support as SourceRef[];
      const refs = [...support, ...claims.flatMap((c) => c.refs)];
      const problem = sourceProblem(refs, await resolveSources(env.DB, userId, refs));
      if (problem) return text(`Not done: ${problem}.`, true);
      const result = await new PublicistActions(env.DB, userId, run.id).createPitch(
        {
          angle: args.angle,
          whyNow: args.whyNow,
          format: args.format,
          topic: args.topic,
          claims,
          support,
        },
        args.reason,
      );
      if ("error" in result) return text(`Not done: ${result.error}.`, true);
      // The Librarian checks it before the owner sees it.
      await env.INGEST.send({
        stage: "ground",
        userId,
        pitchId: result.id,
        check: 1,
      } satisfies PipelineMessage);
      return text(`Pitched (${result.id}); the Librarian will check it before the owner sees it.`);
    },
  };

  const DraftArgs = obj({
    title: str({ minLength: 1, maxLength: 300 }),
    body: str({
      description:
        "The draft in Markdown, in the pitch's format, with a citation mark such as [highlight:<id>] after every factual claim.",
      minLength: 1,
      maxLength: 60_000,
    }),
  });
  const writeDraft: ToolRegistration<typeof DraftArgs> = {
    name: "write_draft",
    // One at a time, so the week's quota and "one draft per pitch" hold.
    executionMode: "sequential",
    description: "Save the starter draft the owner asked for, on the Writing desk.",
    parameters: DraftArgs,
    async execute({ title, body }, api) {
      const run = host.run(String(api.conversationId));
      if (run?.kind !== "draft" || !run.pitchId)
        return text("Not done: drafts are written only when the owner asks for one.", true);
      const env = host.env();
      const userId = host.userId();
      const desk = new WritingDesk(env.DB, userId);
      const pitch = await desk.storedPitch(run.pitchId);
      if (!pitch) return text("Not done: the pitch is gone.", true);
      if (await desk.draftOfPitch(pitch.id))
        return text("Not done: this pitch already has a draft.", true);
      const wrong = formatProblem(pitch.format, body);
      if (wrong) return text(`Not done: ${wrong}. Fix it and call write_draft again.`, true);
      const marks = citationMarks(body);
      if (!marks.some((m) => m.type !== "note"))
        return text(
          "Not done: cite the source of every factual claim, as [highlight:<id>] or [item:<id>].",
          true,
        );
      const sources = await resolveSources(env.DB, userId, marks);
      const problem =
        sourceProblem(marks, sources) ?? (await draftProblem(env.DB, userId, body, sources));
      if (problem) return text(`Not done: ${problem}.`, true);
      const result = await new PublicistActions(env.DB, userId, run.id).createDraft(
        pitch,
        { title, body },
        "The owner asked for a starter draft of this pitch.",
      );
      if ("error" in result) return text(`Not done: ${result.error}.`, true);
      return text(`Saved the draft (${result.id}).`);
    },
  };

  return [...readTools(host), proposePitch, writeDraft] as ToolRegistration[];
}

/**
 * What is wrong with what a draft takes from its sources, phrased for the model, or null (decision
 * 1827): a sentence that gives a figure or a line that quotes somebody cites where it is from, and
 * what stands in quotation marks is in what its line cites, word for word.
 */
export async function draftProblem(
  db: D1Database,
  userId: string,
  body: string,
  sources: ReadonlyMap<string, { title: string }>,
): Promise<string | null> {
  const uncited = (sentence: string) =>
    `a sentence gives a figure or a quotation and cites nothing: “${sentence.slice(0, 160)}”. Put its citation mark right after it, or leave it out`;
  for (const { text: sentence, refs } of sentencesOf(body))
    if (!refs.length && !YOUR_TAKE.test(sentence) && FIGURE.test(sentence))
      return uncited(sentence);
  const words = new Map<string, string>();
  for (const line of body.split("\n").map((l) => l.trim())) {
    if (line.startsWith("#") || YOUR_TAKE.test(line)) continue;
    const quotes = quotationsIn(line);
    if (!quotes.length) continue;
    const refs = citationMarks(line);
    if (!refs.length) return uncited(line);
    for (const quote of quotes) {
      let found = false;
      for (const ref of refs) {
        const key = `${ref.type}:${ref.id}`;
        if (!words.has(key)) words.set(key, (await wordsOf(db, userId, ref)) ?? "");
        // A title stands in quotation marks too.
        found ||= holds(words.get(key) ?? "", quote) || holds(sources.get(key)?.title ?? "", quote);
      }
      if (!found)
        return `“${quote.slice(0, 160)}” is not in what it cites, word for word: quote the source exactly, or say it in your own words without quotation marks`;
    }
  }
  return null;
}

/** A line left for the owner to fill in, which the prompt asks for where their view is missing. */
const YOUR_TAKE = /^(?:[-*+]\s+)?\W*your take:/i;
/** A figure a reader would want the source of: a number of two digits or more, or a share. */
const FIGURE = /\d[\d.,]*\s?%|(?<![\p{L}\d/-])\d[\d.,]*\d(?![\p{L}\d/-])/u;

/** The Librarian's grounding check: reading the cited material and recording a verdict per claim. */
export function groundingTools(host: PublicistToolHost): ToolRegistration[] {
  const VerdictArgs = obj({
    verdicts: arr(
      obj({
        claim: int({ minimum: 1, description: "The claim's number" }),
        supported: bool(),
        reason: str({ description: "Why, in one sentence.", minLength: 3, maxLength: 600 }),
      }),
      { minItems: 1, maxItems: 20 },
    ),
  });
  const recordGrounding: ToolRegistration<typeof VerdictArgs> = {
    name: "record_grounding",
    // One at a time, so the week's quota and "one draft per pitch" hold.
    executionMode: "sequential",
    description:
      "Record whether each claim of the pitch is supported by what it cites. Call once, covering every claim.",
    parameters: VerdictArgs,
    async execute({ verdicts }, api) {
      const run = host.run(String(api.conversationId));
      if (run?.kind !== "grounding" || !run.pitchId)
        return text("Not done: there is no pitch to check in this run.", true);
      const env = host.env();
      const pitch = await new WritingDesk(env.DB, host.userId()).storedPitch(run.pitchId);
      if (pitch?.state !== "checking")
        return text("Not done: the pitch is not waiting for a check.", true);
      const byClaim = new Map(verdicts.map((v) => [v.claim, v]));
      const missing = pitch.claims.map((_c, i) => i + 1).filter((n) => !byClaim.has(n));
      if (missing.length)
        return text(`Not done: give a verdict for claim ${missing.join(", ")} too.`, true);
      const recorded: ClaimVerdict[] = pitch.claims.map(
        (_c, i) => byClaim.get(i + 1) as ClaimVerdict,
      );
      const unsupported = recorded.filter((v) => !v.supported);
      const withheld = unsupported.length
        ? `Unsupported: ${unsupported.map((v) => `claim ${v.claim} (“${pitch.claims[v.claim - 1]?.text}”): ${v.reason}`).join("; ")}`
        : null;
      await new PublicistActions(env.DB, host.userId(), run.id).recordCheck(
        pitch,
        recorded,
        withheld,
      );
      return text(
        withheld
          ? "Recorded: the pitch is withheld."
          : "Recorded: the pitch is shown to the owner.",
      );
    },
  };
  const [, readItem] = readTools(host);
  return [readItem, recordGrounding] as ToolRegistration[];
}
