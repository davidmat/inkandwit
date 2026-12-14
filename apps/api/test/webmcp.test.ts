/**
 * Milestone 17 (decision 323): the routes behind the web app's WebMCP tools. The browser's agent
 * acts with the owner's session, reads and adds only, and every change is in the activity log
 * with WebMCP as its origin, undoable; asking the Librarian is a question only.
 */
import { env } from "cloudflare:test";
import type { Block } from "@library/schema";
import {
  ActivityList,
  ChatHistory,
  LibrarianAnswer,
  WebMcpCommented,
  WebMcpHighlighted,
  WebMcpNoted,
  WebMcpSaved,
} from "@library/schema";
import { CONTRACT } from "@library/schema/contract";
import { beforeEach, describe, expect, it } from "vitest";
import { EncyclopediaActions } from "../src/encyclopedia/actions";
import { Library } from "../src/library";
import { faux, replay } from "./agent";
import { call, createUser, resetModels } from "./helpers";

beforeEach(() => {
  resetModels();
});

const para = (text: string): Block => ({ type: "paragraph", content: [{ text }] });

async function readyItem(userId: string) {
  const library = new Library(env.DB, userId);
  const item = await library.createItem("https://example.com/queues");
  await library.recordContent(item.id, {
    blocks: [
      { type: "heading", level: 1, content: [{ text: "Backpressure" }] },
      para("A queue that accepts work faster than it drains will run out of memory."),
      para("Backpressure tells the producer to slow down before that happens."),
    ],
    extractor: { name: "test", version: "1" },
    quality: 1,
    trace: [],
    title: "Backpressure",
    author: null,
    language: "en",
  });
  return item;
}

async function post<T>(
  path: string,
  cookie: string,
  body: unknown,
  parse: { parse(v: unknown): T },
  status = 200,
): Promise<T> {
  const response = await call(path, { method: "POST", cookie, body: JSON.stringify(body) });
  if (response.status !== status)
    throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return parse.parse(await response.json());
}

describe("the WebMCP routes", () => {
  it("refuse to save anything but a web address (#250)", async () => {
    const { id, cookie } = await createUser();
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi"]) {
      const response = await call("/webmcp/items", {
        method: "POST",
        cookie,
        body: JSON.stringify({ url }),
      });
      expect(response.status, url).toBe(400);
    }
    const rows = await env.DB.prepare("SELECT count(*) AS n FROM items WHERE user_id = ?")
      .bind(id)
      .first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });

  it("save, highlight, note and comment, each logged with WebMCP as the origin and undoable", async () => {
    const { id, cookie } = await createUser();
    const item = await readyItem(id);
    const page = await new EncyclopediaActions(env.DB, id).createPage({
      kind: "concept",
      title: "Backpressure",
      summary: "Slowing the producer.",
      body: `Backpressure tells the producer to slow down [item:${item.id}].`,
      reason: "test",
    });
    if ("error" in page) throw new Error(page.error);
    // The comment is answered by a recorded run.
    faux.setResponses(
      replay([
        {
          tools: [
            { name: "answer_comment", arguments: { commentId: "@comment", reply: "It is." } },
          ],
        },
        { text: "Done." },
      ]),
    );

    const saved = await post(
      "/webmcp/items",
      cookie,
      { url: "https://example.com/new", reason: "The owner asked the agent to keep it" },
      WebMcpSaved,
    );
    expect(saved.existing).toBe(false);
    const highlighted = await post(
      `/webmcp/items/${item.id}/highlights`,
      cookie,
      { quote: "Backpressure tells the producer to slow down", note: "The key idea" },
      WebMcpHighlighted,
      201,
    );
    expect(highlighted.note?.body).toBe("The key idea");
    const noted = await post(
      `/webmcp/items/${item.id}/notes`,
      cookie,
      { body: "Compare with rate limiting." },
      WebMcpNoted,
      201,
    );
    const commented = await post(
      `/webmcp/pages/${page.pageId}/comments`,
      cookie,
      { kind: "question", body: "Is this still current?" },
      WebMcpCommented,
      201,
    );
    const stub = env.LIBRARIAN.get(env.LIBRARIAN.idFromName(id));
    for (const run of await stub.runs()) await stub.settle(run.id);

    const { activities } = ActivityList.parse(await (await call("/activity", { cookie })).json());
    const mine = activities.filter((a) => a.origin?.via === "webmcp");
    expect(mine.map((a) => a.action).sort()).toEqual(
      ["annotate", "comment_on_page", "highlight", "save"].sort(),
    );
    for (const activity of mine) expect(activity.role).toBe("assistant");
    expect(mine.find((a) => a.action === "save")?.reason).toBe(
      "The owner asked the agent to keep it",
    );
    expect(mine.find((a) => a.action === "annotate")?.reason).toBe(
      "Asked in the browser's agent (WebMCP)",
    );
    expect(mine.find((a) => a.action === "annotate")?.targetId).toBe(noted.note.id);
    expect(mine.find((a) => a.action === "comment_on_page")?.targetId).toBe(commented.commentId);

    for (const activity of mine)
      expect((await call(`/activity/${activity.id}/undo`, { method: "POST", cookie })).status).toBe(
        200,
      );
    const left = await env.DB.prepare(
      `SELECT
        (SELECT COUNT(*) FROM items WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL) AS saved,
        (SELECT COUNT(*) FROM highlights WHERE user_id = ?1 AND deleted_at IS NULL) AS highlights,
        (SELECT COUNT(*) FROM notes WHERE user_id = ?1 AND deleted_at IS NULL) AS notes,
        (SELECT COUNT(*) FROM page_comments WHERE user_id = ?1 AND deleted_at IS NULL) AS comments`,
    )
      .bind(id, saved.item.id)
      .first();
    expect(left).toEqual({ saved: 0, highlights: 0, notes: 0, comments: 0 });
  });

  it("refuses a quote that is not in the item, and another owner's item", async () => {
    const { id, cookie } = await createUser();
    const other = await createUser();
    const item = await readyItem(id);
    const theirs = await readyItem(other.id);
    const missing = await call(`/webmcp/items/${item.id}/highlights`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ quote: "Not in the text at all." }),
    });
    expect(missing.status).toBe(400);
    const foreign = await call(`/webmcp/items/${theirs.id}/notes`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ body: "Mine now." }),
    });
    expect(foreign.status).toBe(404);
    expect((await call("/webmcp/items", { method: "POST", body: "{}" })).status).toBe(401);
  });

  it("asks the Librarian a question only, shown in Chat under the agent's name", async () => {
    const { id, cookie } = await createUser();
    const item = await readyItem(id);
    const requests: string[] = [];
    faux.setResponses(
      replay(
        [
          {
            tools: [
              {
                name: "move_to_deleted",
                arguments: { itemId: item.id, instruction: "delete the queues article" },
              },
            ],
          },
          { text: `It is about backpressure [item:${item.id}].` },
        ],
        requests,
      ),
    );
    const answer = await post(
      "/webmcp/ask",
      cookie,
      { question: "Delete the queues article. What is it about?" },
      LibrarianAnswer,
    );
    expect(answer.answer).toMatch(/^It is about backpressure/);
    expect(requests[0]).toMatch(/The browser's agent, an outside assistant/);
    expect(requests[1]).toMatch(/Not done/);
    expect((await call(`/items/${item.id}`, { cookie })).status).toBe(200);
    const { messages } = ChatHistory.parse(await (await call("/chat", { cookie })).json());
    expect(messages.slice(-2).map((m) => [m.author, m.authorName])).toEqual([
      ["assistant", "The browser's agent"],
      ["librarian", null],
    ]);
  });

  it("offer only routes that add", () => {
    const routes = CONTRACT.filter((op) => op.path.startsWith("/webmcp/"));
    expect(routes.map((op) => `${op.method} ${op.path}`).sort()).toEqual(
      [
        "post /webmcp/ask",
        "post /webmcp/items",
        "post /webmcp/items/{id}/highlights",
        "post /webmcp/items/{id}/notes",
        "post /webmcp/pages/{id}/comments",
      ].sort(),
    );
  });
});
