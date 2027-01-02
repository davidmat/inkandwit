/**
 * The web app's WebMCP tools (milestone 17, decision 323): what the browser's own agent may add to
 * the library through the API. Like an outside assistant over MCP it reads and adds only (decision
 * 172), and every change is logged with WebMCP as its origin. Reads use the app's own routes,
 * except where what a model may be given differs from what the owner is shown (decision 734).
 */
import { z } from "zod";
import { Highlight, Item, Note } from "./library";

const reason = z.string().trim().max(500).optional();

/**
 * The record of a change in the activity log, which the app's notice undoes it by; null when
 * nothing changed, and when the API is older than the app.
 */
const activityId = z.string().nullable().default(null);

/** Body of `POST /webmcp/items`: save a link. */
// Only web pages: like `SaveRequest`, never `file:`, `data:`, `javascript:` or `upload:` (#250).
export const WebMcpSave = z.object({ url: z.url({ protocol: /^https?$/ }).max(2000), reason });
export type WebMcpSave = z.infer<typeof WebMcpSave>;

export const WebMcpSaved = z.object({ item: Item, existing: z.boolean(), activityId });
export type WebMcpSaved = z.infer<typeof WebMcpSaved>;

/** Body of `POST /webmcp/items/{id}/highlights`: highlight a passage, found by its exact words. */
export const WebMcpHighlight = z.object({
  quote: z.string().trim().min(1).max(4000),
  note: z.string().trim().min(1).max(4000).optional(),
  reason,
});
export type WebMcpHighlight = z.infer<typeof WebMcpHighlight>;

export const WebMcpHighlighted = z.object({
  highlight: Highlight,
  note: Note.nullable(),
  activityId,
});
export type WebMcpHighlighted = z.infer<typeof WebMcpHighlighted>;

/** Body of `POST /webmcp/items/{id}/notes`: a note on the item. */
export const WebMcpNote = z.object({ body: z.string().trim().min(1).max(4000), reason });
export type WebMcpNote = z.infer<typeof WebMcpNote>;

export const WebMcpNoted = z.object({ note: Note, activityId });
export type WebMcpNoted = z.infer<typeof WebMcpNoted>;

/** Body of `POST /webmcp/pages/{id}/comments`: a comment the Librarian answers. */
export const WebMcpComment = z.object({
  kind: z.enum(["correction", "suggestion", "question"]),
  body: z.string().trim().min(1).max(4000),
  quote: z.string().trim().min(1).max(1000).optional(),
  reason,
});
export type WebMcpComment = z.infer<typeof WebMcpComment>;

export const WebMcpCommented = z.object({ commentId: z.string(), activityId });
export type WebMcpCommented = z.infer<typeof WebMcpCommented>;

/** Query of `GET /webmcp/bulletin`: `next` of the answer before. */
export const WebMcpCards = z.object({ cursor: z.string().max(100).optional() });
export type WebMcpCards = z.infer<typeof WebMcpCards>;

/** Body of `POST /webmcp/ask`: a question for the Librarian, shown in the owner's Chat. */
/** A question, or the `questionId` of one whose answer was still being written. */
export const WebMcpAsk = z
  .object({
    question: z.string().trim().min(1).max(2000).optional(),
    questionId: z.string().min(1).max(100).optional(),
  })
  .refine((asked) => asked.question !== undefined || asked.questionId !== undefined);
export type WebMcpAsk = z.infer<typeof WebMcpAsk>;

/** The name the browser's agent goes by in Chat and in the activity log. */
export const WEBMCP_AGENT_NAME = "The browser's agent";
