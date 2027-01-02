/**
 * The Publicist's surfaces (docs/product-spec.md, "The Publicist"): pitches, drafts and the Writing
 * desk, and the Publicist's Membership section. The helpers here are shared by the API and the web
 * app: they read citation marks out of a draft and turn a draft into the text the owner copies out.
 */
import { z } from "zod";

/** The formats the Publicist pitches and drafts in (decision 48). */
export const PitchFormat = z.enum(["x", "linkedin", "article"]);
export type PitchFormat = z.infer<typeof PitchFormat>;

export const FORMAT_LABEL: Record<PitchFormat, string> = {
  x: "X post or thread",
  linkedin: "LinkedIn post",
  article: "Long-form article",
};

/** Most characters in one X post, citation marks not counted. */
export const X_POST_LIMIT = 280;
/** Most posts in one X thread. */
export const X_THREAD_LIMIT = 12;
/** Most characters in a LinkedIn post, citation marks not counted. */
export const LINKEDIN_LIMIT = 3000;

/** Something in the library a pitch or a draft rests on. */
export const SourceRefType = z.enum(["highlight", "note", "item"]);
export type SourceRefType = z.infer<typeof SourceRefType>;

export const SourceRef = z.object({ type: SourceRefType, id: z.string() });
export type SourceRef = z.infer<typeof SourceRef>;

/** A source as the Writing desk shows it. */
export const ResolvedSource = SourceRef.extend({
  itemId: z.string(),
  /** The item's title, or its address when it has none. */
  title: z.string(),
  /** The item's original address. */
  url: z.string(),
  /** The highlighted passage (a highlight, or the highlight a note is on). */
  quote: z.string().nullable(),
  /** The owner's note (a note, or the note on a highlight). */
  note: z.string().nullable(),
});
export type ResolvedSource = z.infer<typeof ResolvedSource>;

/** A factual statement in a pitch, with the sources it rests on. */
export const PitchClaim = z.object({ text: z.string(), sources: z.array(ResolvedSource) });
export type PitchClaim = z.infer<typeof PitchClaim>;

/** The Librarian's verdict on one claim (decision 45). */
export const ClaimVerdict = z.object({
  /** 1-based, in the order of the pitch's claims. */
  claim: z.number().int().positive(),
  supported: z.boolean(),
  reason: z.string(),
});
export type ClaimVerdict = z.infer<typeof ClaimVerdict>;

/**
 * `checking`: written, waiting for the Librarian's grounding check, not shown; `ready`: shown on
 * the Writing desk; `withheld`: the check found an unsupported claim (or material that may not be
 * published), not shown; `dismissed` by the owner; `drafted`: a starter draft exists; `published`:
 * its draft was marked published.
 */
export const PitchState = z.enum([
  "checking",
  "ready",
  "withheld",
  "dismissed",
  "drafted",
  "published",
]);
export type PitchState = z.infer<typeof PitchState>;

export const Pitch = z.object({
  id: z.string(),
  angle: z.string(),
  whyNow: z.string(),
  format: PitchFormat,
  /** A few words naming what the piece is about; published topics are not pitched again. */
  topic: z.string(),
  claims: z.array(PitchClaim),
  /** The highlights and notes that support the pitch. */
  support: z.array(ResolvedSource),
  state: PitchState,
  verdicts: z.array(ClaimVerdict),
  checkedAt: z.number().nullable(),
  /** Why a withheld pitch is not shown. */
  withheldReason: z.string().nullable(),
  draftId: z.string().nullable(),
  createdAt: z.number(),
});
export type Pitch = z.infer<typeof Pitch>;

export const PitchList = z.object({ pitches: z.array(Pitch) });
export type PitchList = z.infer<typeof PitchList>;

/** A citation mark in a draft, as the Writing desk shows it. */
export const DraftCitation = ResolvedSource.extend({
  /** True for the owner's own notes: what the owner thinks, not what a source says. */
  owner: z.boolean(),
  /** False when the material is now marked "not for publication" (or gone). */
  publishable: z.boolean(),
});
export type DraftCitation = z.infer<typeof DraftCitation>;

export const Draft = z.object({
  id: z.string(),
  pitchId: z.string().nullable(),
  format: PitchFormat,
  topic: z.string(),
  title: z.string(),
  /** Markdown with citation marks such as [highlight:<id>] after each claim. */
  body: z.string(),
  citations: z.array(DraftCitation),
  publishedAt: z.number().nullable(),
  publishedUrl: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Draft = z.infer<typeof Draft>;

export const DraftList = z.object({ drafts: z.array(Draft) });
export type DraftList = z.infer<typeof DraftList>;

/** Body of `POST /drafts`: a draft of the owner's own, without a pitch. */
export const CreateDraft = z.object({
  format: PitchFormat,
  title: z.string().trim().min(1).max(300),
  body: z.string().max(100_000).default(""),
  topic: z.string().trim().max(200).optional(),
});
export type CreateDraft = z.infer<typeof CreateDraft>;

/** Body of `PATCH /drafts/:id`. */
export const DraftUpdate = z
  .object({
    title: z.string().trim().min(1).max(300),
    body: z.string().max(100_000),
    format: PitchFormat,
    topic: z.string().trim().min(1).max(200),
    /**
     * The `updatedAt` of the draft these words were written on (decision 1115): a draft that was
     * changed since is left as it is, and answered with 409.
     */
    basedOn: z.number(),
  })
  .partial()
  .refine((u) => Object.keys(u).some((key) => key !== "basedOn"), "nothing to update");
export type DraftUpdate = z.infer<typeof DraftUpdate>;

/** Body of `POST /drafts/:id/publish`: where the owner published it (decision 52). */
export const PublishDraft = z.object({
  url: z
    .string()
    .trim()
    .max(8_000)
    .url()
    .refine((u) => /^https?:\/\//i.test(u), "an http or https address"),
});
export type PublishDraft = z.infer<typeof PublishDraft>;

/** How long the Notes to the Publicist may be: the form and the API share it (#939). */
export const PUBLICIST_NOTES_MAX = 4_000;

/** The Publicist's settings, each as it is checked. */
const PUBLICIST = {
  /** The formats the Publicist may pitch. */
  formats: z.array(PitchFormat).min(1),
  /** The most pitches a week, reached only in a busy reading week; 0 stops pitching. */
  pitchesPerWeek: z.number().int().min(0).max(10),
  /** Free text the Publicist reads on every run: voice, subjects to avoid, audience. */
  notes: z.string().max(PUBLICIST_NOTES_MAX),
};

/** The Publicist's section of Membership. Missing values take their defaults. */
export const PublicistSettings = z.object({
  formats: PUBLICIST.formats.default(["x", "linkedin", "article"]),
  pitchesPerWeek: PUBLICIST.pitchesPerWeek.default(3),
  notes: PUBLICIST.notes.default(""),
});
export type PublicistSettings = z.infer<typeof PublicistSettings>;

/**
 * The Publicist's settings a change carries: any of them, and nothing for one that is absent. A
 * default here would be read as a change, and put back what the member did not touch.
 */
export const PublicistSettingsUpdate = z.object(PUBLICIST).partial();
export type PublicistSettingsUpdate = z.infer<typeof PublicistSettingsUpdate>;

/** A citation mark: `[highlight:<id>]`, `[note:<id>]` or `[item:<id>]`. */
export const CITATION_MARK = /\[(highlight|note|item):([A-Za-z0-9-]+)\]/g;

/** The citation marks in a body, in order of first appearance. */
export function citationMarks(body: string): SourceRef[] {
  const seen = new Set<string>();
  const refs: SourceRef[] = [];
  for (const [, type, id] of body.matchAll(CITATION_MARK)) {
    const key = `${type}:${id}`;
    if (!type || !id || seen.has(key)) continue;
    seen.add(key);
    refs.push({ type: type as SourceRefType, id });
  }
  return refs;
}

/** A body without its citation marks, with the spaces they leave tidied. */
export function withoutMarks(body: string): string {
  return (
    body
      .replace(CITATION_MARK, "")
      // Each run of spaces is tried once, from its start: without the look-behind a long run of
      // spaces backtracks quadratically (#252).
      .replace(/(?<![ \t])[ \t]+(?=[.,;:!?)])/g, "")
      .replace(/(?<![ \t])[ \t]+$/gm, "")
      .replace(/(\S)[ \t]{2,}/g, "$1 ")
  );
}

/** The posts of an X draft: parts separated by a line holding only `---`. */
export function xPosts(body: string): string[] {
  return body
    .split(/^[ \t]*---[ \t]*$/m)
    .map((post) => post.trim())
    .filter(Boolean);
}

/** What is wrong with a body for its format, or null. Citation marks are not counted. */
export function formatProblem(format: PitchFormat, body: string): string | null {
  if (!body.trim()) return "the draft is empty";
  if (format === "x") {
    const posts = xPosts(body);
    if (posts.length > X_THREAD_LIMIT) return `an X thread has at most ${X_THREAD_LIMIT} posts`;
    const long = posts.findIndex((post) => withoutMarks(post).length > X_POST_LIMIT);
    if (long >= 0)
      return `post ${long + 1} is longer than ${X_POST_LIMIT} characters (without citation marks)`;
  }
  if (format === "linkedin" && withoutMarks(body).trim().length > LINKEDIN_LIMIT)
    return `a LinkedIn post is at most ${LINKEDIN_LIMIT} characters (without citation marks)`;
  return null;
}

/**
 * The text the owner copies out (decision 47: drafts leave by copy or the share sheet). Posts
 * lose their citation marks; an article keeps its sources as numbered references to their
 * original addresses. The owner's own notes are the owner's words and are never listed as sources.
 */
export function exportDraft(draft: Pick<Draft, "format" | "title" | "body" | "citations">): string {
  if (draft.format !== "article") {
    const text = withoutMarks(draft.body).trim();
    return draft.format === "x" ? xPosts(text).join("\n\n") : text;
  }
  const numbers = new Map<string, number>();
  const sources: string[] = [];
  const byKey = new Map(draft.citations.map((c) => [`${c.type}:${c.id}`, c]));
  const body = draft.body.replace(CITATION_MARK, (_mark, type: string, id: string) => {
    const citation = byKey.get(`${type}:${id}`);
    if (!citation || citation.owner) return "";
    let n = numbers.get(citation.url);
    if (n === undefined) {
      n = sources.length + 1;
      numbers.set(citation.url, n);
      sources.push(`[${n}] ${citation.title}: ${citation.url}`);
    }
    return `[${n}]`;
  });
  const text = withoutMarks(body).trim();
  const title = /^#\s/.test(text) ? "" : `# ${draft.title}\n\n`;
  return `${title}${text}${sources.length ? `\n\nSources\n${sources.join("\n")}` : ""}`;
}
