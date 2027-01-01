import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main, proveLibrary, TEXT_WITHIN_MS } from "./check-library.ts";

const PAGE = "https://stage.inkandwit.app";
const LIBRARY = { api: "https://api.test", web: "https://web.test", session: "token" };

type Broken = Record<string, () => Response | Promise<Response>>;

/** Staging's API, as far as the check asks it, with what `broken` answers in its place. */
function standIn(broken: Broken = {}, statuses = ["queued", "extracting", "ready"]) {
  const items = [{ id: "theirs", url: "https://example.org/", status: "ready" }];
  const deleted: typeof items = [];
  const asked: string[] = [];
  let looks = 0;
  const fetchImpl = (async (input: URL, init: RequestInit) => {
    const { pathname, search } = input;
    const line = `${init.method} ${pathname}`;
    asked.push(`${line}${pathname === "/items" ? "" : search}`);
    const headers = init.headers as Record<string, string>;
    expect(headers.Cookie).toBe("__Host-session=token");
    expect(headers.Origin).toBe(LIBRARY.web);
    const instead = broken[line];
    if (instead) return instead();
    if (line === "GET /me") return Response.json({ id: "a", name: "Claude (test)" });
    if (line === "GET /shelves") return Response.json({ all: 1 });
    if (line === "GET /sync") return Response.json({ items: [], cursor: "c" });
    if (line === "POST /items") {
      const { url } = JSON.parse(String(init.body)) as { url: string };
      items.push({ id: "new", url, status: "queued" });
      return Response.json({ id: "new", status: "queued" }, { status: 202 });
    }
    if (line === "GET /items")
      return Response.json({ items: [...(search.includes("view=deleted") ? deleted : items)] });
    if (line === "GET /items/new")
      return Response.json({
        id: "new",
        status: statuses[Math.min(looks++, statuses.length - 1)],
      });
    if (line === "GET /items/new/content") return Response.json({ blocks: [{}] });
    if (init.method === "DELETE") {
      // As the API does: into Deleted first, and for good only from there.
      const from = search === "?permanently=true" ? deleted : items;
      const at = from.findIndex(({ id }) => pathname === `/items/${id}`);
      if (at < 0) return Response.json({}, { status: 409 });
      const gone = from.splice(at, 1);
      if (from === items) deleted.push(...gone);
      return new Response(null, { status: 204 });
    }
    throw new Error(`Not asked for: ${line}`);
  }) as unknown as typeof fetch;
  let waited = 0;
  const wait = async (ms: number) => {
    waited += ms;
  };
  return {
    asked,
    items,
    deleted,
    waited: () => waited,
    prove: () => proveLibrary(LIBRARY, PAGE, { fetchImpl, wait }),
  };
}

describe("the proof", () => {
  it("reads, saves a page, waits for its text and deletes that page alone", async () => {
    const staging = standIn();
    await staging.prove();
    expect(staging.asked.slice(0, 4)).toEqual([
      "GET /me",
      "GET /shelves",
      "GET /sync",
      "POST /items",
    ]);
    expect(staging.asked).toContain("DELETE /items/new?permanently=true");
    expect(staging.items.map(({ id }) => id)).toEqual(["theirs"]);
  });

  it("removes what a run that was cut short left behind, and nothing else", async () => {
    const staging = standIn();
    staging.items.push(
      { id: "left", url: `${PAGE}/?deploy-check=1`, status: "ready" },
      { id: "like", url: `${PAGE}/?other=1`, status: "ready" },
    );
    await staging.prove();
    expect(staging.items.map(({ id }) => id)).toEqual(["theirs", "like"]);
    expect(staging.deleted).toEqual([]);
  });

  it("names the step that failed, in fixed words", async () => {
    const broken = (status = 500) => Response.json({ error: "D1_ERROR: words" }, { status });
    const cases: [Broken, string][] = [
      [{ "GET /me": () => broken(401) }, "Read the account: answered 401"],
      [{ "GET /shelves": () => broken() }, "Count the shelves: answered 500"],
      [{ "GET /shelves": () => Response.json({}) }, "Count the shelves: the answer is not"],
      [{ "GET /sync": () => broken(503) }, "Read the library: answered 503"],
      [{ "GET /sync": () => new Response("<html>") }, "Read the library: the answer is not"],
      [{ "GET /sync": () => Promise.reject(new Error("words")) }, "Read the library: no answer"],
      [{ "POST /items": () => broken(403) }, "Save a page: answered 403"],
      [
        { "GET /items/new/content": () => Response.json({ blocks: [] }) },
        "Read its text: the answer is not",
      ],
      [{ "DELETE /items/new": () => broken() }, "Delete the page: answered 500"],
    ];
    for (const [answers, words] of cases) {
      const error = await standIn(answers)
        .prove()
        .then(
          () => "",
          (reason: Error) => reason.message,
        );
      expect(error).toContain(words);
      expect(error).not.toContain("D1_ERROR");
    }
  });

  it("gives up on a page that fails or has no text in time, and deletes it all the same", async () => {
    const failed = standIn({}, ["queued", "failed"]);
    await expect(failed.prove()).rejects.toThrow("could not be read");
    expect(failed.items.map(({ id }) => id)).toEqual(["theirs"]);
    const stuck = standIn({}, ["queued"]);
    await expect(stuck.prove()).rejects.toThrow("no text after 90 seconds, still queued");
    expect(stuck.waited()).toBe(TEXT_WITHIN_MS);
    expect(stuck.items.map(({ id }) => id)).toEqual(["theirs"]);
  });
});

describe("the run", () => {
  afterEach(() => vi.restoreAllMocks());
  const log = () => vi.spyOn(console, "log").mockImplementation(() => {});

  it("warns and goes on while the environment has no passkey", async () => {
    const said = log();
    const prove = vi.fn();
    await main(PAGE, " ", prove);
    expect(prove).not.toHaveBeenCalled();
    expect(said.mock.calls.join()).toContain("::warning");
  });

  it("tries a second time, and fails when that fails too", async () => {
    log();
    const wait = vi.fn(async () => {});
    const once = vi.fn().mockRejectedValueOnce(new Error("lost")).mockResolvedValue(undefined);
    await main(PAGE, '{"web":"x"}', once, wait);
    expect(once).toHaveBeenCalledTimes(2);
    const never = vi.fn().mockRejectedValue(new Error("Sign in: refused"));
    await expect(main(PAGE, "{}", never, wait)).rejects.toThrow("Sign in: refused");
    expect(never).toHaveBeenCalledTimes(2);
  });

  it("says nothing of a secret it cannot read, and goes nowhere but to staging", async () => {
    log();
    await expect(main(PAGE, "not-json-but-secret")).rejects.toThrow(
      /^The secret STAGING_PASSKEY is not the text of a passkey file$/,
    );
    const production = JSON.stringify({ web: "https://members.inkandwit.app" });
    await expect(main(PAGE, production, undefined, async () => {})).rejects.toThrow(
      "never used anywhere else",
    );
  });

  it("is a step of staging's deploy alone, and the last that can stop production", () => {
    const text = readFileSync(
      new URL("../.github/workflows/deploy-environment.yml", import.meta.url),
      "utf8",
    );
    const steps = text.split(/^(?= {6}- )/m).filter((step) => /check-library/.test(step));
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatch(/^ {8}if: inputs\.environment == 'staging'$/m);
    expect(text.match(/STAGING_PASSKEY/g)).toHaveLength(2);
    expect(steps[0]?.match(/STAGING_PASSKEY/g)).toHaveLength(2);
  });
});
