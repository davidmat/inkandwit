/**
 * Issue #258: writes that a model turn or two runs make at the same time. Tools that write run one
 * at a time within a turn, a page revision written over a page that changed since it was read
 * fails cleanly, and two standing instructions in one turn are both kept.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { Membership } from "@library/schema";
import { describe, expect, it, vi } from "vitest";
import { cardTools } from "../src/agent/cards";
import { encyclopediaTools } from "../src/agent/encyclopedia";
import { oneAtATime, READ_ONLY_TOOLS } from "../src/agent/gate";
import { memoryRunNotes } from "../src/agent/run-notes";
import { librarianTools } from "../src/agent/tools";
import { EncyclopediaActions, PAGE_CHANGED, pageChanged } from "../src/encyclopedia/actions";
import { InstructedActions } from "../src/encyclopedia/items";
import { withdrawSources } from "../src/encyclopedia/lifecycle";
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

  it("run one at a time in the toolsets the Librarian is given", async () => {
    const { id: userId } = await createUser();
    const stub = env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId));
    const seen = await runInDurableObject(stub, (instance) => {
      type Tools = { tools?: { name: string; executionMode?: string }[] };
      const extensions = (
        instance as unknown as { installExtension(): Record<string, Tools> }
      ).installExtension();
      const modes: Record<string, string | undefined> = {};
      for (const name of ["librarian", "recall", "owner"])
        for (const tool of extensions[name]?.tools ?? []) modes[tool.name] = tool.executionMode;
      return modes;
    });
    expect(Object.keys(seen)).toEqual(
      expect.arrayContaining([
        "write_section",
        "post_recall",
        "remember_instruction",
        "compile_now",
      ]),
    );
    for (const [name, mode] of Object.entries(seen))
      expect(mode, name).toBe(READ_ONLY_TOOLS.has(name) ? undefined : "sequential");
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

  it("tells the Librarian to read the page again when write_section lands on a changed page", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(
      cookie,
      "https://example.com/stale-section",
      article("Bit rot", ["Stored data decays a little every year."]),
    );
    const actions = new EncyclopediaActions(env.DB, userId);
    const created = await actions.createPage({
      kind: "concept",
      title: "Bit rot",
      summary: "Stored data that decays.",
      body: `Stored data decays a little every year [item:${itemId}].`,
      reason: "test",
    });
    if ("error" in created) throw new Error(created.error);
    const stale = await actions.pages.row(created.pageId);
    if (!stale) throw new Error("no page");
    await new Promise((resolve) => setTimeout(resolve, 2));
    const first = await actions.writeSection({
      pageId: created.pageId,
      heading: "History",
      text: `Data decays every year [item:${itemId}].`,
      reason: "test",
    });
    expect(first).toMatchObject({ ok: true });
    // The second write read the page before the first was saved.
    const read = vi.spyOn(actions.pages, "row").mockResolvedValueOnce(stale);
    const second = await actions.writeSection({
      pageId: created.pageId,
      heading: "Causes",
      text: `Stored data decays [item:${itemId}].`,
      reason: "test",
    });
    read.mockRestore();
    expect(second).toEqual({ error: PAGE_CHANGED });
    const page = await actions.pages.row(created.pageId);
    expect(page?.body).toContain("## History");
    expect(page?.body).not.toContain("## Causes");
  });

  it("is withdrawn again from what it says now when it changed during an owner's delete", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(
      cookie,
      "https://example.com/withdrawn",
      article("Link decay", ["Links stop working within a decade."]),
    );
    const otherId = await saveAndProcess(
      cookie,
      "https://example.com/kept",
      article("Server moves", ["Servers move and their links break."]),
    );
    const actions = new EncyclopediaActions(env.DB, userId);
    const created = await actions.createPage({
      kind: "concept",
      title: "Link decay",
      summary: "Links that stop working.",
      body: `Links stop working within a decade [item:${itemId}]. Servers move [item:${otherId}].`,
      reason: "test",
    });
    if ("error" in created) throw new Error(created.error);
    // The first batch fails as if a Librarian revision had landed between the read and the write.
    let failed = false;
    const db = new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch" && !failed)
          return async () => {
            failed = true;
            throw new Error(
              "D1_ERROR: UNIQUE constraint failed: page_revisions.page_id, page_revisions.revision: SQLITE_CONSTRAINT",
            );
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const withdrawal = await withdrawSources(db, userId, new Set([`item:${itemId}`]), {
      type: "item",
      id: itemId,
      label: "Link decay",
    });
    expect(failed).toBe(true);
    expect(withdrawal.revised).toEqual([{ id: created.pageId, title: "Link decay" }]);
    const page = await actions.pages.row(created.pageId);
    expect(page?.body).not.toContain(itemId);
    expect(page?.body).toContain(otherId);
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
