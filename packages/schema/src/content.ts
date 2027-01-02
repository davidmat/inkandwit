import { z } from "zod";

/**
 * Canonical content: structured blocks (docs/architecture.md, "Extraction").
 * The reader, the highlighter and enrichment all read this form.
 */

export const Mark = z.enum(["bold", "italic", "code", "strike", "sub", "sup"]);
export type Mark = z.infer<typeof Mark>;

/**
 * A run of text with formatting, or inline math. Line breaks are "\n" inside text. A run another
 * run of the same text leads to has an `id`, and the one that leads there names it in `to`: a
 * note's number and its note, a link to a heading (decision 1632).
 */
export const Inline = z.union([
  z.object({
    text: z.string(),
    marks: z.array(Mark).optional(),
    href: z.string().optional(),
    id: z.string().optional(),
    to: z.string().optional(),
  }),
  z.object({ math: z.string() }),
]);
export type Inline = z.infer<typeof Inline>;

/**
 * Where a passage of a video or audio transcript is in the media, in seconds. Not part of the text
 * model: it only says what to play.
 */
export interface TimeRange {
  start: number;
  end: number;
}

export type Block =
  | { type: "paragraph"; content: Inline[]; time?: TimeRange }
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; content: Inline[] }
  | { type: "code"; language: string | null; text: string }
  | { type: "list"; ordered: boolean; start?: number; items: Block[][] }
  | { type: "quote"; blocks: Block[] }
  | ImageBlock
  | { type: "table"; rows: TableRow[] }
  | { type: "math"; latex: string }
  | VideoBlock
  | AudioBlock
  | EmbedBlock
  /** A break between two parts of a text (`<hr>`). It has no text of its own. */
  | { type: "rule" };

/** A picture in the body, or a drawing kept from the page (`data:image/svg+xml`, decision 1059). */
export interface ImageBlock {
  type: "image";
  src: string;
  alt: string;
  caption?: Inline[];
  /** Its size in pixels as its page gives it, so the reader keeps its place before it loads. */
  width?: number;
  height?: number;
  /**
   * What the picture shows, in a model's words (decision 1065). Not part of the text model: search,
   * the summary and the Librarian read it, and a screen reader hears it where `alt` is empty.
   */
  description?: string;
}

/**
 * A video in the body (decision 1041). `src` is a file a browser can play, or the page of a video
 * on YouTube or Vimeo in its canonical form (`platformVideo` in urls.ts reads it).
 */
export interface VideoBlock {
  type: "video";
  src: string;
  poster?: string;
  caption?: Inline[];
  /** Its size in pixels as its page gives it. */
  width?: number;
  height?: number;
  /** Seconds. */
  duration?: number;
  /** The second the page starts it at. */
  start?: number;
  /** A silent clip that repeats (what X calls a GIF). */
  loop?: boolean;
  captions?: Captions[];
  transcript?: Block[];
}

/** A recording in the body: a file a browser can play. */
export interface AudioBlock {
  type: "audio";
  src: string;
  title?: string;
  caption?: Inline[];
  /** Seconds. */
  duration?: number;
  captions?: Captions[];
  /**
   * What is said in it: timed paragraphs, as a video item's transcript is (decision 1049). Part
   * of the text model, after the caption.
   */
  transcript?: Block[];
}

/** A captions or subtitles file the page gives with a player (`<track>`, WebVTT). */
export interface Captions {
  src: string;
  /** The language the page says it is in (`srclang`). */
  language?: string;
}

/** Something a page embedded that the app cannot show itself: its place, its name and its link. */
export interface EmbedBlock {
  type: "embed";
  url: string;
  title?: string;
}

/** A cell over more than one column or row says over how many. */
export interface TableCell {
  header: boolean;
  content: Inline[];
  colspan?: number;
  rowspan?: number;
}

export type TableRow = { cells: TableCell[] };

export const BlockType = z.enum([
  "paragraph",
  "heading",
  "code",
  "list",
  "quote",
  "image",
  "table",
  "math",
  "video",
  "audio",
  "embed",
  "rule",
]);
export type BlockType = z.infer<typeof BlockType>;

const TimeRangeSchema = z.object({
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
});

const TableRowSchema = z.object({
  cells: z.array(
    z.object({
      header: z.boolean(),
      content: z.array(Inline),
      colspan: z.number().int().min(2).optional(),
      rowspan: z.number().int().min(2).optional(),
    }),
  ),
});

const CaptionsSchema = z.object({ src: z.string(), language: z.string().optional() });

export const Block: z.ZodType<Block> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("paragraph"),
      content: z.array(Inline),
      time: TimeRangeSchema.optional(),
    }),
    z.object({
      type: z.literal("heading"),
      level: z.union([
        z.literal(1),
        z.literal(2),
        z.literal(3),
        z.literal(4),
        z.literal(5),
        z.literal(6),
      ]),
      content: z.array(Inline),
    }),
    z.object({ type: z.literal("code"), language: z.string().nullable(), text: z.string() }),
    z.object({
      type: z.literal("list"),
      ordered: z.boolean(),
      start: z.number().int().optional(),
      items: z.array(z.array(Block)),
    }),
    z.object({ type: z.literal("quote"), blocks: z.array(Block) }),
    z.object({
      type: z.literal("image"),
      src: z.string(),
      alt: z.string(),
      caption: z.array(Inline).optional(),
      width: z.number().positive().optional(),
      height: z.number().positive().optional(),
      description: z.string().optional(),
    }),
    z.object({ type: z.literal("table"), rows: z.array(TableRowSchema) }),
    z.object({ type: z.literal("math"), latex: z.string() }),
    z.object({
      type: z.literal("video"),
      src: z.string(),
      poster: z.string().optional(),
      caption: z.array(Inline).optional(),
      width: z.number().positive().optional(),
      height: z.number().positive().optional(),
      duration: z.number().nonnegative().optional(),
      start: z.number().positive().optional(),
      loop: z.boolean().optional(),
      captions: z.array(CaptionsSchema).optional(),
      transcript: z.array(Block).optional(),
    }),
    z.object({
      type: z.literal("audio"),
      src: z.string(),
      title: z.string().optional(),
      caption: z.array(Inline).optional(),
      duration: z.number().nonnegative().optional(),
      captions: z.array(CaptionsSchema).optional(),
      transcript: z.array(Block).optional(),
    }),
    z.object({ type: z.literal("embed"), url: z.string(), title: z.string().optional() }),
    z.object({ type: z.literal("rule") }),
  ]),
) as z.ZodType<Block>;

/** Which extractor produced the canonical content. Stored with it so extraction can be re-run. */
export const ExtractorInfo = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
});
export type ExtractorInfo = z.infer<typeof ExtractorInfo>;

export const TimeRange: z.ZodType<TimeRange> = TimeRangeSchema;

export { inlineText } from "./inline";
