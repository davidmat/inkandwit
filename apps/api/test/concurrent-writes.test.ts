/**
 * Issue #258: writes that a model turn or two runs make at the same time. Tools that write run one
 * at a time within a turn, a page revision written over a page that changed since it was read
 * fails cleanly, and two standing instructions in one turn are both kept.
 */
import { env } from "cloudflare:test";
import { Membership } from "@library/schema";
import { describe, expect, it } from "vitest";
import { cardTools } from "../src/agent/cards";
import { encyclopediaTools } from "../src/agent/encyclopedia";
import { oneAtATime, READ_ONLY_TOOLS } from "../src/agent/gate";
import { memoryRunNotes } from "../src/agent/run-notes";
import { librarianTools } from "../src/agent/tools";
import { EncyclopediaActions, PAGE_CHANGED, pageChanged } from "../src/encyclopedia/actions";
import { InstructedActions } from "../src/encyclopedia/items";
import { call, createUser, testEnv } from "./helpers";
import { article, saveAndProcess } from "./intelligence";

describe("tools in one model turn", () => {
  it("run one at a time when they write, and at once when they only read", () => {
    const host = {
      env: () => testEnv,
      userId: () => "u",
      run: () => null,
      notes: memoryRunNotes(),
    };
    const tools = oneAtATime([
      ...librarianTools(host),
      ...encyclopediaTools(host),
      ...cardTools(host),
    ]);
    for (const tool of tools)
      expect(tool.executionMode, tool.name).toBe(
        READ_ONLY_TOOLS.has(tool.name) ? undefined : "sequential",
      );
    expect(tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(["write_section", "propose_acquisition", "post_card", "post_recall"]),
    );
  });
});

describe("a page revised by two writers", () => {
  it("refuses the second revision of what it read, and keeps the first", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(
      cookie,
      "https://example.com/two-writers",
      article("Link rot", ["Half of all links stop working within a decade."]),
    );
    const actions = new EncyclopediaActions(env.DB, userId);
    const created = await actions.createPage({
      kind: "concept",
      title: "Link rot",
      summary: "Links that stop working.",
      body: `Links stop working within a decade [item:${itemId}].`,
      reason: "test",
    });
    if ("error" in created) throw new Error(created.error);
    // The second writer read the page before the first one saved its section.
    const stale = await actions.pages.row(created.pageId);
    if (!stale) throw new Error("no page");
    await new Promise((resolve) => setTimeout(resolve, 2));
    const first = await actions.writeSection({
      pageId: created.pageId,
      heading: "History",
      text: `Links decay within a decade [item:${itemId}].`,
      reason: "test",
    });
    expect(first).toMatchObject({ ok: true });
    const { sources } = await actions.check(stale.body);
    const { statements } = await actions.revisionStatements(
      stale,
      {
        title: stale.title,
        summary: stale.summary,
        body: `${stale.body}\n\n## Causes\n\nServers move [item:${itemId}].`,
        cause: "compile",
        activityId: null,
      },
      sources,
      Date.now(),
    );
    const failure = await env.DB.batch(statements).catch((error: unknown) => error);
    expect(pageChanged(failure)).toBe(true);
    const page = await actions.pages.row(created.pageId);
    expect(page?.body).toContain("## History");
    expect(page?.body).not.toContain("## Causes");
    expect(PAGE_CHANGED).toMatch(/read it again/);
  });
});

describe("standing instructions", () => {
  it("are both kept when two are given in one turn", async () => {
    const { id: userId, cookie } = await createUser();
    const body = "From now on, never suggest crypto to me, and always prefer long reads.";
    const actions = new InstructedActions(env.DB, userId, null, {
      via: "chat",
      id: "m1",
      body,
      author: "owner",
    });
    const results = await Promise.all([
      actions.rememberInstruction("Never suggest crypto.", "never suggest crypto to me"),
      actions.rememberInstruction("Always prefer long reads.", "always prefer long reads"),
    ]);
    expect(results).toEqual([
      expect.objectContaining({ ok: true }),
      expect.objectContaining({ ok: true }),
    ]);
    const response = await call("/membership", { cookie });
    const { notes } = Membership.parse(await response.json());
    expect(notes).toContain("- Never suggest crypto.");
    expect(notes).toContain("- Always prefer long reads.");
  });
});
