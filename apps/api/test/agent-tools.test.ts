/**
 * Every tool an agent has, and what it can reach (milestone 21, decision 1087). Saved pages, feeds
 * and search results are words a stranger wrote, and an agent reads them, so what a tool can do is
 * what those words could at worst talk an agent into. A new tool fails here until it is written
 * down, here and in `docs/security.md`.
 */
import { env, runInDurableObject } from "cloudflare:test";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { beforeAll, describe, expect, it } from "vitest";
// The page a person reads, which must name each tool too.
import page from "../../../docs/security.md?raw";
import { OUTSIDE_TEXT_RUNS, READ_ONLY_TOOLS } from "../src/agent/gate";
import { createUser } from "./helpers";

/**
 * - `reads`: the member's own library, and changes nothing.
 * - `searches`: sends its words to the web search service, and changes nothing.
 * - `adds`: writes a page, a card, a suggestion or a link in the member's own library.
 * - `changes`: replaces or puts away something of it, which the activity log can undo.
 * - `instructed`: does so only on the member's own words, which it must quote.
 * - `starts`: another run of the same agent.
 */
type Reach = "reads" | "searches" | "adds" | "changes" | "instructed" | "starts";

const TOOLS: Record<string, Record<string, Reach>> = {
  metering: {},
  librarian: {
    search_library: "reads",
    read_item: "reads",
    search_web: "searches",
    list_reading: "reads",
    list_topics: "reads",
    merge_topics: "changes",
    find_duplicates: "reads",
    merge_items: "changes",
    link_catalogue: "reads",
    add_relation_type: "adds",
    rename_topic: "changes",
    propose_acquisition: "adds",
    adjust_interest: "changes",
    read_page: "reads",
    list_page_kinds: "reads",
    create_page: "adds",
    write_section: "changes",
    split_page: "changes",
    merge_pages: "changes",
    retire_page: "changes",
    link_pages: "adds",
    add_page_kind: "adds",
    answer_comment: "adds",
    post_card: "adds",
    suggest_source: "adds",
    suggest_collection: "adds",
    change_collection: "changes",
    resurface_item: "changes",
    set_tags: "changes",
    set_topics: "changes",
    archive_item: "instructed",
    mark_done: "instructed",
    move_to_deleted: "instructed",
    remember_instruction: "instructed",
  },
  recall: { post_recall: "adds" },
  owner: { remember_about_owner: "instructed", complete_task: "instructed", compile_now: "starts" },
  publicist: {
    search_library: "reads",
    read_item: "reads",
    propose_pitch: "adds",
    write_draft: "changes",
  },
  grounding: { read_item: "reads", record_grounding: "changes" },
  today: {},
};

let installed: Record<string, { name: string; replay?: string; mode?: string }[]>;

beforeAll(async () => {
  const { id } = await createUser();
  const stub = env.LIBRARIAN.get(env.LIBRARIAN.idFromName(id));
  installed = await runInDurableObject(stub, (instance) => {
    const extensions = (
      instance as unknown as {
        installExtension(): Record<string, { tools?: ToolRegistration[] }>;
      }
    ).installExtension();
    return Object.fromEntries(
      Object.entries(extensions).map(([name, extension]) => [
        name,
        (extension.tools ?? []).map((tool) => ({
          name: tool.name,
          ...(tool.replay ? { replay: String(tool.replay) } : {}),
          ...(tool.executionMode ? { mode: String(tool.executionMode) } : {}),
        })),
      ]),
    );
  });
});

const harmless = (reach: Reach | undefined) => reach === "reads" || reach === "searches";

describe("the agents' tools", () => {
  it("are these and no others", () => {
    const names = Object.fromEntries(
      Object.entries(installed).map(([role, tools]) => [role, tools.map((t) => t.name).sort()]),
    );
    expect(names).toEqual(
      Object.fromEntries(
        Object.entries(TOOLS).map(([role, tools]) => [role, Object.keys(tools).sort()]),
      ),
    );
  });

  it("are run again after an interruption only when they change nothing", () => {
    for (const [role, tools] of Object.entries(installed))
      for (const tool of tools)
        expect(tool.replay === "safe", `${role}: ${tool.name}`).toBe(
          harmless(TOOLS[role]?.[tool.name]),
        );
  });

  it("change the library one at a time", () => {
    for (const tool of [...(installed.librarian ?? []), ...(installed.owner ?? [])])
      if (!READ_ONLY_TOOLS.has(tool.name)) expect(tool.mode, tool.name).toBe("sequential");
  });

  it("are open to a run that reads the open web only when they change nothing", () => {
    // `librarian-guards.test.ts` tries each of the others in such a run and sees it refused.
    expect([...OUTSIDE_TEXT_RUNS].sort()).toEqual(["discover", "periodicals", "references"]);
    for (const name of READ_ONLY_TOOLS) expect(harmless(TOOLS.librarian?.[name]), name).toBe(true);
    const reading = Object.entries(TOOLS.librarian ?? {}).filter(([, reach]) => harmless(reach));
    expect([...READ_ONLY_TOOLS].sort()).toEqual(reading.map(([name]) => name).sort());
  });

  it("are all named in docs/security.md", () => {
    for (const [role, tools] of Object.entries(TOOLS))
      for (const name of Object.keys(tools))
        expect(page, `${role}: ${name}`).toContain(`\`${name}\``);
  });
});
