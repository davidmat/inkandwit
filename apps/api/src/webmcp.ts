/**
 * The routes behind the web app's WebMCP tools (milestone 17, decision 323). The browser's own
 * agent acts for the signed-in owner, so these routes use the owner's session, but every change
 * goes through `AssistantActions` with WebMCP as its origin: read and add only (decision 172),
 * logged with its reason and undo steps. The tools' reads use the app's ordinary routes.
 */
import {
  WEBMCP_AGENT_NAME,
  WebMcpAsk,
  WebMcpComment,
  type WebMcpCommented,
  WebMcpHighlight,
  type WebMcpHighlighted,
  WebMcpNote,
  type WebMcpNoted,
  type WebMcpOrigin,
  WebMcpSave,
  type WebMcpSaved,
} from "@library/schema";
import { Hono } from "hono";
import { AgentBudgetRefused, agentRuntime, NotAnswered } from "./agent/runtime";
import { AssistantActions, COMMENTS_ENOUGH } from "./assistant";
import type { AppEnv } from "./auth";
import { refuseSave, savingRefused } from "./rate-limits";

const ORIGIN: WebMcpOrigin = { via: "webmcp" };

export const webmcp = new Hono<AppEnv>();

const actions = (env: Env, userId: string) => new AssistantActions(env, userId, ORIGIN);

/** The body, parsed, or a 400 with what was wrong. */
async function body<T>(
  request: Request,
  schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
): Promise<T | null> {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  return parsed.success ? parsed.data : null;
}

webmcp.post("/items", async (c) => {
  const input = await body(c.req.raw, WebMcpSave);
  if (!input) return c.json({ error: "give a url" }, 400);
  const refusal = await savingRefused(c.env, c.var.userId);
  if (refusal) return refuseSave(c, refusal);
  const result = await actions(c.env, c.var.userId).save(input.url, input.reason);
  if ("error" in result) return c.json({ error: result.error }, 400);
  return c.json({ item: result.item, existing: result.existing } satisfies WebMcpSaved);
});

webmcp.post("/items/:id/highlights", async (c) => {
  const input = await body(c.req.raw, WebMcpHighlight);
  if (!input) return c.json({ error: "give the passage to highlight, word for word" }, 400);
  const result = await actions(c.env, c.var.userId).highlight(
    c.req.param("id"),
    { quote: input.quote, ...(input.note ? { note: input.note } : {}) },
    input.reason,
  );
  if ("error" in result)
    return c.json({ error: result.error }, result.error === "no such item" ? 404 : 400);
  return c.json(
    { highlight: result.highlight, note: result.note } satisfies WebMcpHighlighted,
    201,
  );
});

webmcp.post("/items/:id/notes", async (c) => {
  const input = await body(c.req.raw, WebMcpNote);
  if (!input) return c.json({ error: "give the note" }, 400);
  const result = await actions(c.env, c.var.userId).annotate(
    { type: "item", id: c.req.param("id") },
    input.body,
    input.reason,
  );
  if ("error" in result) return c.json({ error: result.error }, 404);
  return c.json({ note: result.note } satisfies WebMcpNoted, 201);
});

webmcp.post("/pages/:id/comments", async (c) => {
  const input = await body(c.req.raw, WebMcpComment);
  if (!input) return c.json({ error: "give the comment" }, 400);
  const result = await actions(c.env, c.var.userId).commentOnPage(
    {
      pageId: c.req.param("id"),
      kind: input.kind,
      body: input.body,
      ...(input.quote ? { quote: input.quote } : {}),
    },
    input.reason,
  );
  if ("error" in result)
    return c.json({ error: result.error }, result.error === COMMENTS_ENOUGH ? 429 : 404);
  return c.json({ commentId: result.commentId } satisfies WebMcpCommented, 201);
});

/** A question only: shown in the owner's Chat under the agent's name, and changes nothing. */
webmcp.post("/ask", async (c) => {
  const input = await body(c.req.raw, WebMcpAsk);
  if (!input) return c.json({ error: "ask a question" }, 400);
  try {
    const answer = await agentRuntime(c.env).ask(
      c.var.userId,
      input.questionId ? { questionId: input.questionId } : { question: input.question as string },
      // The browser's agent has no connection of its own: it is known by its name.
      { name: WEBMCP_AGENT_NAME, client: null },
    );
    return c.json(answer);
  } catch (error) {
    if (error instanceof AgentBudgetRefused) return c.json({ error: error.message }, 429);
    if (error instanceof NotAnswered) return c.json({ error: error.message }, 502);
    throw error;
  }
});
