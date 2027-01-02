/**
 * The integrations gateway (milestone 19, criterion 16; decisions 844 and 845): X, web search,
 * page rendering and transcripts are services with a switch, state and figures, and an edited
 * post is read again once. That no code outside the gateway calls one is
 * `integrations-boundary.test.ts`; that a member's day of X posts holds is `x-api.test.ts`.
 *
 * The test files share one database, and the switches are everyone's: a test turns one off only
 * through `withPortalSetting`, and reads figures as what a call added, never as a total.
 */
import { env } from "cloudflare:test";
import { BudgetRefused, NO_TEXT_KEPT } from "@library/ai";
import {
  INTEGRATIONS,
  type Integration,
  type Item,
  ItemMedia,
  integrationFigures,
  SaveResponse,
} from "@library/schema";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { modelsFor } from "../src/ai";
import { portalIntegrations, setIntegration } from "../src/integrations";
import {
  failureOf,
  failureOfStatus,
  IntegrationOff,
  integrationOn,
  recordCall,
  switchKey,
  through,
} from "../src/integrations/gateway";
import { WorkloadOff } from "../src/integrations/models";
import { renderingFailure, renderPage } from "../src/integrations/rendering";
import {
  type ApiAnswer,
  type ApiPost,
  XApi,
  xApiFor,
  xCapture,
  xFailure,
} from "../src/integrations/x-api";
import { editedIds, runXCompliance } from "../src/integrations/x-compliance";
import { noteEdits, rereadEditedPosts, TRIES } from "../src/integrations/x-edits";
import { refreshOldXArticles } from "../src/integrations/x-refresh";
import { Library, type SnapshotRecord } from "../src/library";
import { StageSkipped, transcriptFor } from "../src/media";
import {
  fetchPage,
  MAX_ATTEMPTS,
  recoverStalledJobs,
  STALLED_AFTER_MS,
  type StageDeps,
} from "../src/pipeline";
import { OUR_FAULT } from "../src/reasons";
import { rollUp, statistics } from "../src/statistics";
import { RETRIES_A_RUN, retryUnrendered } from "../src/unrendered";
import {
  ARTICLE,
  call,
  createUser,
  drainQueue,
  noFetch,
  queued,
  resetModels,
  testEnv,
  withPortalSetting,
} from "./helpers";
import type { FakeGateway } from "./models";

const DAY = 86_400_000;

let gateway: FakeGateway;
beforeEach(() => {
  gateway = resetModels();
  queued.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

/** A service switched off for as long as `during` runs. */
const off = (id: Integration, during: () => Promise<void>) =>
  withPortalSetting(switchKey(id), "0", during);

const state = (id: Integration) =>
  env.DB.prepare(
    "SELECT last_ok_at, last_failed_at, last_failure, failing_since FROM integration_state WHERE id = ?",
  )
    .bind(id)
    .first<{
      last_ok_at: number | null;
      last_failed_at: number | null;
      last_failure: string | null;
      failing_since: number | null;
    }>();

/** A service's figures of one day, as the gateway holds them. */
async function figures(id: Integration, at = Date.now()) {
  const names = integrationFigures(id);
  const { results } = await env.DB.prepare(
    "SELECT metric, value FROM stat_days WHERE day = ? AND metric LIKE ?",
  )
    .bind(Math.floor(at / DAY) * DAY, `integrations.${id}.%`)
    .all<{ metric: string; value: number }>();
  const of = (metric: string) => results.find((row) => row.metric === metric)?.value ?? 0;
  return { calls: of(names.calls), failed: of(names.failed), ms: of(names.ms) };
}

/** What `during` added to a service's figures of today. */
async function added(id: Integration, during: () => Promise<unknown>) {
  const before = await figures(id);
  await during();
  const after = await figures(id);
  return { calls: after.calls - before.calls, failed: after.failed - before.failed };
}

// X's API answers, written by hand in the shape X documents: tests run offline.
let next = 1_950_000_000_000_000_000n + BigInt(Math.floor(Math.random() * 1e12)) * 1_000_000n;
const newPostId = () => {
  next += 1000n;
  return next.toString();
};
const ADA = { id: "11", name: "Ada Lovelace", username: "adalovelace" };
const apiPost = (id: string, text: string, over: Partial<ApiPost> = {}): ApiPost => ({
  id,
  text,
  author_id: ADA.id,
  conversation_id: id,
  created_at: "2026-12-01T10:00:00.000Z",
  ...over,
});

/** A fetch that answers X's API from a table of routes and lists every call. */
function fakeX(routes: (url: URL) => ApiAnswer | Response | null, limit?: number) {
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    calls.push(`${url.pathname}${url.search}`);
    const answer = routes(url);
    if (answer instanceof Response) return answer;
    if (!answer) return Response.json({ errors: [{ detail: "Not found" }] }, { status: 404 });
    return Response.json(answer);
  }) as typeof fetch;
  return { api: new XApi("token", fetchImpl, limit), calls, fetchImpl };
}

async function saveLink(cookie: string, url: string): Promise<string> {
  const response = await call("/items", { method: "POST", cookie, body: JSON.stringify({ url }) });
  return SaveResponse.parse(await response.json()).id;
}

async function blocksOf(itemId: string): Promise<string> {
  const row = await env.DB.prepare("SELECT blocks FROM contents WHERE item_id = ?")
    .bind(itemId)
    .first<{ blocks: string }>();
  return row?.blocks ?? "";
}

const capture = (postId: string) =>
  env.DB.prepare(
    "SELECT thread, post_ids, all_ids, fetched_at, removed_at FROM x_captures WHERE post_id = ?",
  )
    .bind(postId)
    .first<{
      thread: string;
      post_ids: string;
      all_ids: string;
      fetched_at: number;
      removed_at: number | null;
    }>();

const edit = (postId: string) =>
  env.DB.prepare("SELECT tries, read_at FROM x_edits WHERE post_id = ?")
    .bind(postId)
    .first<{ tries: number; read_at: number | null }>();

describe("the gateway's record of a service", () => {
  it("names a failure by its kind, from a status or from an error's words", () => {
    expect([200, 204, 302].map(failureOfStatus)).toEqual([null, null, null]);
    expect([0, 429, 401, 403, 500, 503, 404, 400].map(failureOfStatus)).toEqual([
      "unreachable",
      "limited",
      "refused",
      "refused",
      "down",
      "down",
      "other",
      "other",
    ]);
    // An error that carries a status is read from it; another from its words.
    expect(failureOf(Object.assign(new Error("X API answered"), { status: 429 }))).toBe("limited");
    expect(failureOf(new Error("web search failed (401): bad key"))).toBe("refused");
    expect(failureOf(new Error("web search failed (503): try later"))).toBe("down");
    expect(failureOf(new Error("The operation timed out"))).toBe("unreachable");
    expect(failureOf(new Error("Too Many Requests"))).toBe("limited");
    expect(failureOf(new Error("something else"))).toBe("other");
    expect(failureOf("not an error")).toBe("other");
  });

  it("keeps when a service last answered, since when it fails, and the day's calls", async () => {
    // A day of a year of its own: the files share one database.
    const at = Date.UTC(2011, 2, 3, 10);
    await recordCall(env.DB, "rendering", 400, null, at);
    expect(await state("rendering")).toMatchObject({ last_ok_at: at, failing_since: null });
    await recordCall(env.DB, "rendering", 1_000, "limited", at + 60_000);
    await recordCall(env.DB, "rendering", 600, "down", at + 120_000);
    // Failing since the first failure after the last success, with the kind of the latest.
    expect(await state("rendering")).toEqual({
      last_ok_at: at,
      last_failed_at: at + 120_000,
      last_failure: "down",
      failing_since: at + 60_000,
    });
    expect(await figures("rendering", at)).toEqual({ calls: 3, failed: 2, ms: 2_000 });
    // A call that succeeds ends the failing; the last failure stays to be read.
    await recordCall(env.DB, "rendering", 0, null, at + 180_000);
    expect(await state("rendering")).toEqual({
      last_ok_at: at + 180_000,
      last_failed_at: at + 120_000,
      last_failure: "down",
      failing_since: null,
    });
    expect(await figures("rendering", at)).toEqual({ calls: 4, failed: 2, ms: 2_000 });
    // Never a word that is not a kind, whatever a caller passes.
    await recordCall(env.DB, "rendering", 5, "https://example.com/a-page" as never, at + 240_000);
    expect((await state("rendering"))?.last_failure).toBe("other");
  });

  it("keeps those figures when the statistics count the day again", async () => {
    const at = Date.UTC(2012, 5, 6, 10);
    await recordCall(env.DB, "websearch", 250, null, at);
    await recordCall(env.DB, "websearch", 350, "refused", at + 1_000);
    await rollUp(env.DB, at + 2_000, true);
    await rollUp(env.DB, at + DAY, true, true);
    expect(await figures("websearch", at)).toEqual({ calls: 2, failed: 1, ms: 600 });
    const answer = await statistics(env.DB, 1, at);
    const names = integrationFigures("websearch");
    expect(answer.figures[names.calls]).toEqual([2]);
    expect(answer.figures[names.failed]).toEqual([1]);
    expect(answer.figures[names.ms]).toEqual([600]);
  });

  it("does not fail a call whose record cannot be written", async () => {
    const broken = {
      prepare: () => {
        throw new Error("no database");
      },
    } as unknown as D1Database;
    await expect(recordCall(broken, "x", 10, null)).resolves.toBeUndefined();
  });

  it("makes a call through the switch, times it and records how it went", async () => {
    expect(await added("rendering", () => through(env.DB, "rendering", async () => "ok"))).toEqual({
      calls: 1,
      failed: 0,
    });
    // A call that throws is a failure, and its error goes on as it is.
    const failed = await added("rendering", async () => {
      await expect(
        through(env.DB, "rendering", async () => {
          throw new Error("could not open https://example.com/secret-page: 503");
        }),
      ).rejects.toThrow("secret-page");
    });
    expect(failed).toEqual({ calls: 1, failed: 1 });
    expect((await state("rendering"))?.last_failure).toBe("down");
    // A service that answers its failures: the answer says which kind.
    await through(env.DB, "rendering", async () => 429, {
      failed: (status) => failureOfStatus(status),
    });
    expect((await state("rendering"))?.last_failure).toBe("limited");
    // Off, the call is not made and nothing is counted.
    await off("rendering", async () => {
      const made = vi.fn(async () => "ok");
      const during = await added("rendering", async () => {
        await expect(through(env.DB, "rendering", made)).rejects.toBeInstanceOf(IntegrationOff);
      });
      expect(made).not.toHaveBeenCalled();
      expect(during).toEqual({ calls: 0, failed: 0 });
    });
  });
});

describe("a service's switch", () => {
  it("is on until the admin turns it off, and each change is recorded with nothing else", async () => {
    const admin = await createUser("Switcher");
    const actor = { id: admin.id, name: "Switcher", via: "portal" as const };
    for (const id of INTEGRATIONS) expect(await integrationOn(env.DB, id), id).toBe(true);
    try {
      const set = await setIntegration(testEnv, actor, "websearch", false);
      if ("error" in set) throw new Error(set.error);
      expect(set.map((service) => [service.id, service.on])).toEqual([
        ["x", true],
        ["websearch", false],
        ["rendering", true],
        ["transcripts", true],
        ["podcasts", true],
        ["posts", true],
      ]);
      expect(await integrationOn(env.DB, "websearch")).toBe(false);
      expect(await integrationOn(env.DB, "x")).toBe(true);
    } finally {
      await setIntegration(testEnv, actor, "websearch", true);
      await env.DB.prepare("DELETE FROM portal_settings WHERE key = ?")
        .bind(switchKey("websearch"))
        .run();
    }
    // A name that is no service of the registry changes nothing and leaves no record.
    expect(await setIntegration(testEnv, actor, "feeds", false)).toEqual({
      error: "no such service",
      status: 404,
    });
    const { results } = await env.DB.prepare(
      "SELECT via, action, subject, before, after FROM admin_audit WHERE admin_id = ? ORDER BY seq",
    )
      .bind(admin.id)
      .all();
    expect(results).toEqual([
      {
        via: "portal",
        action: "integration.set",
        subject: "websearch",
        before: '{"on":true}',
        after: '{"on":false}',
      },
      {
        via: "portal",
        action: "integration.set",
        subject: "websearch",
        before: '{"on":false}',
        after: '{"on":true}',
      },
    ]);
  });

  it("is shown with the service's state, its calls and what X allows in a day", async () => {
    const at = Date.UTC(2013, 8, 9, 15);
    await recordCall(env.DB, "transcripts", 50_000, null, at - 3 * DAY);
    await recordCall(env.DB, "transcripts", 30_000, "unreachable", at - 3 * DAY + 1_000);
    await recordCall(env.DB, "transcripts", 40_000, null, at);
    // Eight days back: outside the week.
    await recordCall(env.DB, "transcripts", 10_000, null, at - 8 * DAY);
    await env.DB.prepare("INSERT INTO x_reads (day, posts) VALUES ('2013-09-09', 37)").run();
    const services = await portalIntegrations(
      { DB: env.DB, X_API_BEARER_TOKEN: "token", X_DAILY_POST_LIMIT: "500" },
      at,
    );
    expect(services.map((service) => service.id)).toEqual([...INTEGRATIONS]);
    const transcripts = services.find((service) => service.id === "transcripts");
    expect(transcripts).toMatchObject({
      on: true,
      ready: true,
      today: { calls: 1, failed: 0, ms: 40_000 },
      week: { calls: 3, failed: 1, ms: 120_000 },
      quota: null,
    });
    const x = services.find((service) => service.id === "x");
    expect(x).toMatchObject({ ready: true, quota: { used: 37, limit: 500 } });
    // Without its token X cannot be called at all; the others need nothing of the kind.
    const bare = await portalIntegrations({ DB: env.DB }, at);
    expect(bare.map((service) => [service.id, service.ready])).toEqual([
      ["x", false],
      ["websearch", true],
      ["rendering", true],
      ["transcripts", true],
      ["podcasts", true],
      ["posts", true],
    ]);
    expect(bare[0]?.quota).toEqual({ used: 37, limit: 2000 });
  });
});

describe("X behind the gateway", () => {
  it("records every request the Worker's client makes, by how X answered", async () => {
    const id = newPostId();
    let answer: () => Response = () =>
      Response.json({ data: [apiPost(id, "Hello.")], includes: { users: [ADA] } });
    vi.stubGlobal("fetch", () => {
      return Promise.resolve().then(() => answer());
    });
    const api = xApiFor({ DB: env.DB, X_API_BEARER_TOKEN: "token" });
    if (!api) throw new Error("no client");
    expect(await added("x", () => api.lookup(id))).toEqual({ calls: 1, failed: 0 });
    expect(await state("x")).toMatchObject({ failing_since: null });

    answer = () => Response.json({ title: "Too Many Requests" }, { status: 429 });
    const limited = await added("x", () => api.lookup(id).catch(() => undefined));
    expect(limited).toEqual({ calls: 1, failed: 1 });
    expect((await state("x"))?.last_failure).toBe("limited");
    const since = (await state("x"))?.failing_since;
    expect(since).not.toBeNull();

    answer = () => {
      throw new TypeError("network connection lost");
    };
    await expect(api.lookup(id)).rejects.toThrow("could not be reached");
    expect(await state("x")).toMatchObject({ last_failure: "unreachable", failing_since: since });

    // A post that is gone is the post's doing: X answered, and that ends a run of failures.
    answer = () => Response.json({ title: "Not Found Error" }, { status: 404 });
    const gone = await added("x", () => api.lookup(id).catch(() => undefined));
    expect(gone).toEqual({ calls: 1, failed: 0 });
    expect((await state("x"))?.failing_since).toBeNull();
    expect(xFailure(404)).toBeNull();
    expect(xFailure(200)).toBeNull();
    expect([429, 401, 403, 500, 503, 0].map(xFailure)).toEqual([
      "limited",
      "refused",
      "refused",
      "down",
      "down",
      "unreachable",
    ]);
    // A request X calls wrong is the app's to hear of.
    answer = () => Response.json({ title: "Invalid Request" }, { status: 400 });
    const wrong = await added("x", () => api.lookup(id).catch(() => undefined));
    expect(wrong).toEqual({ calls: 1, failed: 1 });
    expect((await state("x"))?.last_failure).toBe("other");

    // The compliance job's request is one of X's too.
    answer = () => Response.json({ data: { id: "job", status: "created" } });
    expect(await added("x", () => api.createComplianceJob())).toEqual({ calls: 1, failed: 0 });
    expect((await state("x"))?.failing_since).toBeNull();
  });

  it("asks X nothing for an id no post can have", async () => {
    // X's API takes an id of one to nineteen digits, and answers any other as a wrong request.
    const x = fakeX(() => null);
    const address = `https://x.com/adalovelace/status/${"9".repeat(20)}`;
    expect(await xCapture(env.DB, x.api, address)).toBeNull();
    expect(x.calls).toHaveLength(0);
  });

  it("reads no post while it is off, and still uses what is kept", async () => {
    const kept = newPostId();
    const fresh = newPostId();
    const x = fakeX((url) => {
      const id =
        url.searchParams.get("ids") ??
        /conversation_id:(\d+)/.exec(url.searchParams.get("query") ?? "")?.[1] ??
        "0";
      return { data: [apiPost(id, `Post ${id}`)], includes: { users: [ADA] } };
    });
    const address = (id: string) => `https://x.com/adalovelace/status/${id}`;
    expect(await xCapture(env.DB, x.api, address(kept))).toContain(`Post ${kept}`);
    const asked = x.calls.length;
    await off("x", async () => {
      // Nothing is asked of X, and the caller reads the address as a page.
      expect(await xCapture(env.DB, x.api, address(fresh))).toBeNull();
      // What was read before is still given, to any member.
      expect(await xCapture(env.DB, x.api, address(kept))).toContain(`Post ${kept}`);
      // The app's own reading waits too.
      expect(await refreshOldXArticles(testEnv, x.api)).toEqual({});
      expect(await rereadEditedPosts(testEnv, x.api)).toEqual({});
      expect(x.calls.length).toBe(asked);
    });
    // On again, the post is read.
    expect(await xCapture(env.DB, x.api, address(fresh))).toContain(`Post ${fresh}`);
  });
});

describe("page rendering behind the gateway", () => {
  const wall = `<html><head><title>example-news.com</title></head><body><script src="https://ct.captcha-delivery.com/c.js"></script><iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=TEST" title="DataDome CAPTCHA"></iframe></body></html>`;
  const shell = `<html><body><div id="root"></div><script>${"x".repeat(5000)}</script></body></html>`;
  const page = `<html><body><article>${"<p>Text a browser drew. </p>".repeat(40)}</article></body></html>`;

  it("records a page it opened, and counts as its failure only what its own status says", async () => {
    const opened = {
      quickAction: vi.fn(async () => Response.json({ success: true, result: page })),
    };
    const first = await added("rendering", async () => {
      expect(
        await renderPage({ BROWSER: opened as never, DB: env.DB }, "https://example.com/"),
      ).toEqual({ status: 200, html: page, site: null });
    });
    expect(first).toEqual({ calls: 1, failed: 0 });
    const limited = {
      quickAction: vi.fn(async () => Response.json({ success: false }, { status: 429 })),
    };
    const second = await added("rendering", async () => {
      expect(
        await renderPage({ BROWSER: limited as never, DB: env.DB }, "https://example.com/"),
      ).toEqual({ status: 429, html: null, site: null });
    });
    expect(second).toEqual({ calls: 1, failed: 1 });
    expect(await state("rendering")).toMatchObject({ last_failure: "limited" });
    expect((await state("rendering"))?.failing_since).not.toBeNull();
    // A page it could not open is the page's doing, not the service's: 422 is what Cloudflare
    // answers for a page that timed out, crashed or answered with an error. Such pages are most
    // of what is sent here, so the call is counted, no failure is, and the service answered.
    const unopened = {
      quickAction: vi.fn(async () => Response.json({ success: false }, { status: 422 })),
    };
    const third = await added("rendering", async () => {
      expect(
        await renderPage({ BROWSER: unopened as never, DB: env.DB }, "https://example.com/gone"),
      ).toEqual({ status: 422, html: null, site: null });
    });
    expect(third).toEqual({ calls: 1, failed: 0 });
    expect(await state("rendering")).toMatchObject({ failing_since: null });
    // The same for an answer of 200 that carries no page.
    const empty = { quickAction: vi.fn(async () => Response.json({ success: false })) };
    const fourth = await added("rendering", async () => {
      await renderPage({ BROWSER: empty as never, DB: env.DB }, "https://example.com/");
    });
    expect(fourth).toEqual({ calls: 1, failed: 0 });
    // What the service's own status says is its failure, and nothing else.
    expect([429, 401, 403, 500, 503].map(renderingFailure)).toEqual([
      "limited",
      "refused",
      "refused",
      "down",
      "down",
    ]);
    expect([200, 400, 404, 408, 422].map(renderingFailure)).toEqual([null, null, null, null, null]);
    const down = {
      quickAction: vi.fn(async () => Response.json({ success: false }, { status: 503 })),
    };
    const fifth = await added("rendering", async () => {
      await renderPage({ BROWSER: down as never, DB: env.DB }, "https://example.com/");
    });
    expect(fifth).toEqual({ calls: 1, failed: 1 });
    expect(await state("rendering")).toMatchObject({ last_failure: "down" });
    // Left as answering, for the tests after this one.
    await renderPage({ BROWSER: opened as never, DB: env.DB }, "https://example.com/");
  });

  it("opens no browser while it is off: a page keeps what a plain fetch got, or fails", async () => {
    const browser = {
      quickAction: vi.fn(async () => Response.json({ success: true, result: page })),
    };
    const environment = { BROWSER: browser as never, DB: env.DB };
    await off("rendering", async () => {
      // A script shell: little, but it is what there is.
      const unrendered = vi.fn(async () => {});
      expect(
        await fetchPage(
          environment,
          "https://app.example.com/",
          async () => new Response(shell),
          unrendered,
        ),
      ).toMatchObject({ html: shell });
      expect(unrendered).toHaveBeenCalledExactlyOnceWith("off");
      // Nothing at all: the save fails, and says why.
      await expect(
        fetchPage(
          environment,
          "https://app.example.com/",
          async () => new Response("no", { status: 500 }),
        ),
      ).rejects.toThrow(
        "app.example.com is having trouble, or is too busy to answer the Library. It is tried again by itself.",
      );
      // A bot check: no later try can end otherwise, so it is final, and names the extension.
      const walled = fetchPage(
        environment,
        "https://www.example-news.com/a.html",
        async () => new Response(wall, { status: 403 }),
      );
      await expect(walled).rejects.toBeInstanceOf(StageSkipped);
      await expect(walled).rejects.toThrow(
        /^example-news\.com answered .* bot check \(DataDome\).*Chrome extension, .* signed in\.$/,
      );
      expect(browser.quickAction).not.toHaveBeenCalled();
    });
    // On again, the browser opens it.
    expect(
      await fetchPage(environment, "https://app.example.com/", async () => new Response(shell)),
    ).toMatchObject({ html: page });
    expect(browser.quickAction).toHaveBeenCalledTimes(1);
  });

  it("fails a page it cannot open while off, and never holds it: the member's own ways stay open", async () => {
    const user = await createUser();
    const library = new Library(env.DB, user.id);
    const browser = {
      quickAction: vi.fn(async () => Response.json({ success: true, result: page })),
    };
    const answering = (answer: () => Response): StageDeps => ({
      ...noFetch,
      fetchPage: (url) =>
        fetchPage({ BROWSER: browser as never, DB: env.DB }, url, async () => answer()),
    });
    const job = (itemId: string) =>
      env.DB.prepare("SELECT status, attempts FROM jobs WHERE item_id = ? AND stage = 'snapshot'")
        .bind(itemId)
        .first<{ status: string; attempts: number }>();
    await off("rendering", async () => {
      // A bot check fails the save on its first try: no retry would meet anything but the wall.
      const walledUrl = "https://www.example-news.com/walled.html";
      const walled = await saveLink(user.cookie, walledUrl);
      const first = await drainQueue(answering(() => new Response(wall, { status: 403 })));
      expect(first.map((outcome) => outcome.result)).toEqual(["ack"]);
      expect(await job(walled)).toEqual({ status: "failed", attempts: 1 });
      expect(await library.getItem(walled)).toMatchObject({
        status: "failed",
        error: expect.stringMatching(/bot check \(DataDome\).*Chrome extension/),
      });
      // A page that did not answer is tried again like any failure, each try counted, and is
      // given up on the last one with the reason. It is not left queued for the switch.
      const down = await saveLink(user.cookie, "https://down.example.com/story");
      const unanswered = answering(() => new Response("no", { status: 500 }));
      expect((await drainQueue(unanswered)).map((outcome) => outcome.result)).toEqual(["retry"]);
      expect(await job(down)).toEqual({ status: "queued", attempts: 1 });
      queued.push({ stage: "snapshot", userId: user.id, itemId: down });
      await drainQueue(unanswered, MAX_ATTEMPTS);
      expect(await job(down)).toEqual({ status: "failed", attempts: 2 });
      expect(await library.getItem(down)).toMatchObject({
        status: "failed",
        error:
          "down.example.com is having trouble, or is too busy to answer the Library. It is tried again by itself.",
      });
      // What a failed item is for: the extension's save of the page as its member sees it takes
      // the item again. A waiting one it would have answered as it is (decision 752).
      const again = await call("/items", {
        method: "POST",
        cookie: user.cookie,
        body: JSON.stringify({ url: walledUrl, html: ARTICLE }),
      });
      expect(SaveResponse.parse(await again.json())).toEqual({
        id: walled,
        type: "article",
        status: "queued",
        shelf: "reading",
        keptBefore: true,
      });
      await drainQueue(noFetch);
      expect(await library.getItem(walled)).toMatchObject({ status: "ready", error: null });
      expect(browser.quickAction).not.toHaveBeenCalled();
    });
  });
});

describe("what was captured while page rendering was off", () => {
  const shell = `<html><body><div id="root">Loading</div><script>${"x".repeat(5000)}</script></body></html>`;
  const page = `<html><head><title>Drawn</title></head><body><article><h1>Drawn</h1>${"<p>Text a browser drew, long enough to be a paragraph of an article. </p>".repeat(40)}</article></body></html>`;
  let drawn: () => Response;
  const browser = { quickAction: vi.fn(async () => drawn()) };
  const environment = () => ({ ...testEnv, BROWSER: browser as never });
  const answers = (answer: () => Response) => (async () => answer()) as typeof fetch;
  const fetching = (answer: () => Response): StageDeps => ({
    ...noFetch,
    fetchPage: (url, unrendered) => fetchPage(environment(), url, answers(answer), unrendered),
  });
  const nothing = () => new Response("no", { status: 500 });
  const little = () => new Response(shell);
  const mark = async (itemId: string) =>
    (
      await env.DB.prepare(
        "SELECT unrendered_at FROM jobs WHERE item_id = ? AND stage = 'snapshot'",
      )
        .bind(itemId)
        .first<{ unrendered_at: number | null }>()
    )?.unrendered_at ?? null;
  /** Saves a link while the switch is off, and runs its capture to the end. */
  async function savedWhileOff(cookie: string, name: string, answer: () => Response) {
    const id = await saveLink(cookie, `https://${name}.example.com/story`);
    await off("rendering", async () => {
      await drainQueue(fetching(answer), MAX_ATTEMPTS);
    });
    return id;
  }

  beforeEach(async () => {
    // Other tests share the database: only what a test here saves is marked.
    await env.DB.prepare("UPDATE jobs SET unrendered_at = NULL").run();
    queued.length = 0;
    browser.quickAction.mockClear();
    drawn = () => Response.json({ success: true, result: page });
  });

  it("is tried again once the switch is on, and only then", async () => {
    const user = await createUser();
    const library = new Library(env.DB, user.id);
    const failed = await savedWhileOff(user.cookie, "failed", nothing);
    const kept = await savedWhileOff(user.cookie, "kept", little);
    expect(await library.getItem(failed)).toMatchObject({ status: "failed" });
    expect(await library.getItem(kept)).toMatchObject({ status: "ready" });
    expect(await mark(failed)).not.toBeNull();
    expect(await mark(kept)).not.toBeNull();

    await off("rendering", async () => {
      expect(await retryUnrendered(environment(), answers(little))).toEqual({
        retried: 0,
        reread: 0,
      });
    });
    expect(queued).toEqual([]);

    expect(await retryUnrendered(environment(), answers(little))).toEqual({
      retried: 1,
      reread: 1,
    });
    // The page read for the ready item is the one captured: it is not opened a second time.
    expect(browser.quickAction).toHaveBeenCalledTimes(1);
    await drainQueue(fetching(nothing));
    expect(browser.quickAction).toHaveBeenCalledTimes(2);
    for (const id of [failed, kept]) {
      expect(await library.getItem(id)).toMatchObject({ status: "ready", error: null });
      expect(await blocksOf(id)).toContain("Text a browser drew");
      expect(await library.getSnapshot(id)).toMatchObject({ captureMethod: "server" });
      expect(await mark(id)).toBeNull();
    }
    // Each is tried once.
    expect(await retryUnrendered(environment(), answers(little))).toEqual({
      retried: 0,
      reread: 0,
    });
  });

  it("leaves a ready item as it is when a browser shows no more, or nothing", async () => {
    const user = await createUser();
    const library = new Library(env.DB, user.id);
    const outcomes: (() => Response)[] = [
      () => Response.json({ success: true, result: shell }),
      () => Response.json({ success: false }, { status: 422 }),
      () => Response.json({ success: false }, { status: 503 }),
    ];
    for (const [n, outcome] of outcomes.entries()) {
      const id = await savedWhileOff(user.cookie, `short-${n}`, little);
      const before = await library.getItem(id);
      drawn = outcome;
      // The site no longer answers a plain fetch either.
      expect(await retryUnrendered(environment(), answers(nothing))).toEqual({
        retried: 0,
        reread: 0,
      });
      expect(await library.getItem(id)).toEqual(before);
      expect(await mark(id)).toBeNull();
      expect(queued).toEqual([]);
    }
  });

  it("leaves out what its member saved again, archived or deleted, and a paused account's", async () => {
    const user = await createUser();
    const again = await savedWhileOff(user.cookie, "again", nothing);
    const archived = await savedWhileOff(user.cookie, "archived", nothing);
    const deleted = await savedWhileOff(user.cookie, "deleted", nothing);
    await call("/items", {
      method: "POST",
      cookie: user.cookie,
      body: JSON.stringify({ url: "https://again.example.com/story", html: ARTICLE }),
    });
    await drainQueue(noFetch);
    expect(await mark(again)).toBeNull();
    await env.DB.prepare("UPDATE items SET shelf = 'stacks' WHERE id = ?").bind(archived).run();
    await call(`/items/${deleted}`, { method: "DELETE", cookie: user.cookie });

    const away = await createUser();
    const waiting = await savedWhileOff(away.cookie, "paused", nothing);
    await env.DB.prepare("UPDATE users SET paused_at = 1, paused_by = 'admin' WHERE id = ?")
      .bind(away.id)
      .run();
    const run = () => retryUnrendered(environment(), answers(nothing));
    expect(await run()).toEqual({ retried: 0, reread: 0 });
    // It waited: once the account is open again, it is tried.
    await env.DB.prepare("UPDATE users SET paused_at = NULL, paused_by = NULL WHERE id = ?")
      .bind(away.id)
      .run();
    expect(await run()).toEqual({ retried: 1, reread: 0 });
    expect(queued.map((message) => "itemId" in message && message.itemId)).toEqual([waiting]);
  });

  it("takes a few a run, oldest first, and keeps an item the queue would not take", async () => {
    const user = await createUser();
    const ids: string[] = [];
    for (let n = 0; n <= RETRIES_A_RUN; n++) {
      const id = await savedWhileOff(user.cookie, `many-${n}`, nothing);
      await env.DB.prepare(
        "UPDATE jobs SET unrendered_at = ? WHERE item_id = ? AND stage = 'snapshot'",
      )
        .bind(n + 1, id)
        .run();
      ids.push(id);
    }
    const refusing = {
      ...environment(),
      INGEST: {
        send: async () => {
          throw new Error("queue unavailable");
        },
      } as never,
    };
    expect(await retryUnrendered(refusing, answers(nothing))).toEqual({ retried: 0, reread: 0 });
    expect(await new Library(env.DB, user.id).getItem(ids[0] as string)).toMatchObject({
      status: "failed",
      error: expect.stringContaining("is having trouble"),
    });
    expect(await retryUnrendered(environment(), answers(nothing))).toEqual({
      retried: RETRIES_A_RUN,
      reread: 0,
    });
    expect(queued.map((message) => "itemId" in message && message.itemId)).toEqual(
      ids.slice(0, RETRIES_A_RUN),
    );
    queued.length = 0;
  });

  it("is marked by the switch alone: a page that failed with rendering on is not tried again", async () => {
    const user = await createUser();
    drawn = () => Response.json({ success: false }, { status: 422 });
    const id = await saveLink(user.cookie, "https://dead.example.com/story");
    await drainQueue(fetching(nothing), MAX_ATTEMPTS);
    expect(await new Library(env.DB, user.id).getItem(id)).toMatchObject({ status: "failed" });
    expect(await mark(id)).toBeNull();
  });
});

describe("web search behind the gateway", () => {
  it("records a search, and makes none while it is off", async () => {
    const { id } = await createUser();
    const search = async () => (await modelsFor(testEnv, id)).webSearch("queues", "standard");
    expect(await added("websearch", search)).toEqual({ calls: 1, failed: 0 });
    expect(gateway.callsFor("websearch")).toHaveLength(1);
    // Its query is about what a member reads: the AI Gateway's log is told to keep no text of it.
    expect(gateway.webSearchHeaders).toEqual(NO_TEXT_KEPT);
    await off("websearch", async () => {
      const during = await added("websearch", async () => {
        // What asked waits as it does when fair use holds a call (the Librarian says so).
        const refused = await search().catch((error) => error);
        expect(refused).toBeInstanceOf(BudgetRefused);
        expect(refused).toBeInstanceOf(WorkloadOff);
        expect((refused as Error).message).toBe("websearch calls wait for now (switched off)");
      });
      expect(during).toEqual({ calls: 0, failed: 0 });
      expect(gateway.callsFor("websearch")).toHaveLength(1);
    });
    // A search the provider refuses is a failed call, by its kind.
    testEnv.AI = {
      ...gateway.binding,
      websearch: async () => new Response("bad key", { status: 401 }),
    } as unknown as Ai;
    const failed = await added("websearch", () => search().catch(() => undefined));
    expect(failed).toEqual({ calls: 1, failed: 1 });
    expect((await state("websearch"))?.last_failure).toBe("refused");
    // The kind is the status's, never a word of the provider's answer.
    testEnv.AI = {
      ...gateway.binding,
      websearch: async () =>
        new Response("the index is unavailable: timeout after 500 ms, rate limit 429", {
          status: 404,
        }),
    } as unknown as Ai;
    const odd = await added("websearch", () => search().catch(() => undefined));
    expect(odd).toEqual({ calls: 1, failed: 1 });
    expect((await state("websearch"))?.last_failure).toBe("other");
    // Another workload is no service: nothing is counted for it.
    resetModels();
    const embed = await added("websearch", async () => {
      await (await modelsFor(testEnv, id)).embed(["a line"], "essential");
    });
    expect(embed).toEqual({ calls: 0, failed: 0 });
  });
});

describe("transcripts behind the gateway", () => {
  const audio = new TextEncoder().encode(
    "A sentence spoken while transcripts are off. It waits with the rest of the recording until somebody turns them on again, and then all of it is written down.",
  );
  const files = (url: string): StageDeps => ({
    ...noFetch,
    fetchFile: async (asked) => {
      if (asked !== url) throw new Error(`unexpected fetch of ${asked}`);
      return new Response(audio, {
        headers: { "Content-Type": "audio/mpeg", "Content-Length": String(audio.byteLength) },
      });
    },
  });

  it("a transcript waits while they are off, however long, and is made once they are on", async () => {
    const { id: userId, cookie } = await createUser();
    const url = `https://pod.example/episodes/${crypto.randomUUID()}.mp3`;
    const deps = files(url);
    const job = () =>
      env.DB.prepare(
        "SELECT status, attempts, error FROM jobs WHERE user_id = ? AND item_id = ? AND stage = 'transcribe'",
      )
        .bind(userId, id)
        .first<{ status: string; attempts: number; error: string | null }>();
    /** Only this item's messages: the sweep may queue other tests' stalled stages too. */
    const mine = () => {
      const kept = queued.filter((message) => "itemId" in message && message.itemId === id);
      queued.length = 0;
      queued.push(...kept);
    };
    const stall = () =>
      env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE user_id = ?")
        .bind(Date.now() - STALLED_AFTER_MS - 1000, userId)
        .run();
    let id = "";
    // Counts the reads of a part of a stored file: how a recording is read for a model.
    const bucket = testEnv.SNAPSHOTS;
    let pieces = 0;
    testEnv.SNAPSHOTS = new Proxy(bucket, {
      get(target, name) {
        if (name === "get")
          return (key: string, options?: R2GetOptions) => {
            if (options?.range) pieces++;
            return target.get(key, options);
          };
        const value = Reflect.get(target, name);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    onTestFinished(() => {
      testEnv.SNAPSHOTS = bucket;
    });
    await off("transcripts", async () => {
      id = await saveLink(cookie, url);
      const outcomes = await drainQueue(deps);
      // Acknowledged, not retried, and not counted as a try.
      expect(outcomes.find((o) => o.body.stage === "transcribe")?.result).toBe("ack");
      expect(gateway.callsFor("transcribe")).toHaveLength(0);
      expect(await job()).toEqual({ status: "queued", attempts: 0, error: null });
      // The file is there to play, and nothing was summarised without its transcript.
      expect((await call(`/items/${id}/file`, { cookie })).status).toBe(200);
      expect(gateway.callsFor("summarise")).toHaveLength(0);
      // The sweep for stalled stages queues it again, more often than a stage is ever tried,
      // and never counts it: it is not given up while the switch is off.
      for (let sweep = 0; sweep < MAX_ATTEMPTS + 2; sweep++) {
        await stall();
        await recoverStalledJobs(testEnv);
        mine();
        expect(queued).toContainEqual({ stage: "transcribe", userId, itemId: id });
        await drainQueue(deps);
        expect(await job(), `sweep ${sweep}`).toEqual({
          status: "queued",
          attempts: 0,
          error: null,
        });
      }
      expect(gateway.callsFor("transcribe")).toHaveLength(0);
      // Each of those runs stopped before it read the recording: a wait costs a look.
      expect(pieces).toBe(0);
    });
    // On again: the next sweep queues it, the transcript is made and the summary follows.
    await stall();
    await recoverStalledJobs(testEnv);
    mine();
    const made = await added("transcripts", () => drainQueue(deps));
    expect(made).toEqual({ calls: 1, failed: 0 });
    expect(gateway.callsFor("transcribe")).toHaveLength(1);
    expect(pieces).toBe(1);
    expect(await job()).toMatchObject({ status: "done" });
    const media = ItemMedia.parse(await (await call(`/items/${id}/media`, { cookie })).json());
    expect(media.transcript.source).toBe("transcribe");
    expect(gateway.summaries()).toHaveLength(1);
  });

  it("a transcript's stage that keeps dying is still given up while they are off", async () => {
    const { id: userId, cookie } = await createUser();
    const url = `https://pod.example/episodes/${crypto.randomUUID()}.mp3`;
    const job = (id: string) =>
      env.DB.prepare(
        "SELECT status, attempts, error FROM jobs WHERE user_id = ? AND item_id = ? AND stage = 'transcribe'",
      )
        .bind(userId, id)
        .first<{ status: string; attempts: number; error: string | null }>();
    await off("transcripts", async () => {
      const id = await saveLink(cookie, url);
      await drainQueue(files(url));
      expect(await job(id)).toEqual({ status: "queued", attempts: 0, error: null });
      // Its runs die holding the stage: each took a try and gave none back. That is not waiting
      // for the switch, so the sweep gives it up after as many tries as any stage gets.
      const stalled = Date.now() - STALLED_AFTER_MS - 1000;
      const dying = (attempts: number) =>
        env.DB.prepare(
          "UPDATE jobs SET status = 'running', attempts = ?, updated_at = ? WHERE user_id = ? AND item_id = ? AND stage = 'transcribe'",
        )
          .bind(attempts, stalled, userId, id)
          .run();
      await dying(MAX_ATTEMPTS - 1);
      queued.length = 0;
      await recoverStalledJobs(testEnv);
      expect(queued).toContainEqual({ stage: "transcribe", userId, itemId: id });
      // Queued again, and the sweep's own requeue is not a try while the switch is off.
      expect(await job(id)).toEqual({ status: "queued", attempts: MAX_ATTEMPTS - 1, error: null });
      await dying(MAX_ATTEMPTS);
      queued.length = 0;
      await recoverStalledJobs(testEnv);
      expect(await job(id)).toEqual({
        status: "failed",
        attempts: MAX_ATTEMPTS,
        error: OUR_FAULT,
      });
      // Without a transcript the item is still enriched from what its page said.
      expect(queued).toContainEqual({ stage: "enrich", userId, itemId: id });
      expect(queued).not.toContainEqual({ stage: "transcribe", userId, itemId: id });
      queued.length = 0;
    });
  });

  it("a recording on a page is not fetched for a model while they are off", async () => {
    const { id: userId } = await createUser();
    const recording = "https://pod.example/shows/an-episode.mp3";
    const html = `<html><body><article><p>Show notes.</p><audio src="${recording}"></audio></article></body></html>`;
    const page = {
      get: vi.fn(async (key: string) => (key === "page" ? { text: async () => html } : null)),
      head: vi.fn(async () => null),
      put: vi.fn(async () => null),
    };
    const fetchFile = vi.fn(async () => new Response(audio));
    const item = { id: "an-item", url: "https://pod.example/shows/an-episode" } as Item;
    const snapshot = { key: "page", contentType: "text/html" } as SnapshotRecord;
    const models = await modelsFor(testEnv, userId);
    const transcript = (isOff: boolean) =>
      transcriptFor(page as unknown as R2Bucket, models, item, snapshot, userId, {
        fetchFile,
        transcriptsOff: async () => isOff,
      });
    // Off: the stage waits as for a refused call, and nothing was fetched or looked for.
    await expect(transcript(true)).rejects.toBeInstanceOf(WorkloadOff);
    expect(fetchFile).not.toHaveBeenCalled();
    expect(page.head).not.toHaveBeenCalled();
    // On, the same stage goes on to fetch the recording (this stand-in bucket keeps none).
    await transcript(false).catch(() => undefined);
    expect(fetchFile).toHaveBeenCalledWith(recording);
  });

  it("a model that watches a video is the same service", async () => {
    const { id } = await createUser();
    const watch = async () =>
      (await modelsFor(testEnv, id)).watch(
        "https://www.youtube.com/watch?v=q1Talk",
        "What is said?",
        "essential",
      );
    expect(await added("transcripts", watch)).toEqual({ calls: 1, failed: 0 });
    await off("transcripts", async () => {
      await expect(watch()).rejects.toBeInstanceOf(BudgetRefused);
      expect(gateway.callsFor("watch")).toHaveLength(1);
    });
  });
});

describe("a post edited on X", () => {
  // Reports other tests left waiting are not this one's: the files share one database.
  beforeEach(async () => {
    await env.DB.prepare("UPDATE x_edits SET read_at = 0 WHERE read_at IS NULL").run();
  });

  /** X with one post in two versions: the first as it was saved, the second after the edit. */
  function editedPost(text = "Second version.") {
    const first = newPostId();
    const second = newPostId();
    const versions = [first, second];
    let edited = false;
    const x = fakeX((url) => {
      const asked =
        url.searchParams.get("ids") ??
        /conversation_id:(\d+)/.exec(url.searchParams.get("query") ?? "")?.[1];
      if (!asked) return null;
      // Each version answers under its own id, and names every version, oldest first.
      const post =
        asked === second
          ? apiPost(second, text, { edit_history_tweet_ids: versions })
          : apiPost(first, "First version.", {
              edit_history_tweet_ids: edited ? versions : [first],
            });
      return { data: [post], includes: { users: [ADA] } };
    });
    return {
      ...x,
      first,
      second,
      address: `https://x.com/adalovelace/status/${first}`,
      edit: () => {
        edited = true;
      },
    };
  }

  it("is read from the lines of X's check that say rehydrate", () => {
    expect(
      editedIds(
        [
          '{"id":"1","action":"delete","reason":"deleted"}',
          '{"id":"4","action":"rehydrate","reason":"tweet_edited"}',
          "not a line",
          '{"id":"7","action":"rehydrate"}',
          "",
        ].join("\n"),
      ),
    ).toEqual(["4", "7"]);
  });

  it("is read again once, at its newest version, into the items that hold it", async () => {
    const x = editedPost();
    const ada = await createUser();
    const item = await saveLink(ada.cookie, x.address);
    await drainQueue({ ...noFetch, xApi: x.api });
    expect(await blocksOf(item)).toContain("First version.");
    const before = await capture(x.first);
    expect(JSON.parse(before?.all_ids ?? "[]")).toEqual([x.first]);

    // X's check reports the kept post as edited. A post no capture holds is not kept.
    x.edit();
    const at = Date.now() + 1_000;
    expect(await noteEdits(env.DB, [x.first, "1"], at)).toBe(1);
    expect(await edit(x.first)).toEqual({ tries: 0, read_at: null });
    expect(await edit("1")).toBeNull();

    const asked = x.calls.length;
    queued.length = 0;
    expect(await rereadEditedPosts(testEnv, x.api, at)).toEqual({ edited: 1, recaptured: 1 });
    expect(x.calls.length).toBeGreaterThan(asked);
    expect(await edit(x.first)).toEqual({ tries: 0, read_at: at });
    // The new copy is kept in the old one's place, under the ids of both versions: a save of
    // either address finds it, and the check for deleted posts asks about both.
    const after = await capture(x.first);
    expect(after?.fetched_at).toBe(at);
    expect(after?.thread).toContain("Second version.");
    expect(after?.thread).not.toContain("First version.");
    expect(JSON.parse(after?.post_ids ?? "[]")).toEqual([x.first, x.second]);
    expect(JSON.parse(after?.all_ids ?? "[]")).toEqual([x.first, x.second]);
    // The item is captured again from the new copy, without another read of X.
    expect(queued).toEqual([{ stage: "snapshot", userId: ada.id, itemId: item }]);
    const read = x.calls.length;
    await drainQueue({ ...noFetch, xApi: x.api });
    expect(x.calls.length).toBe(read);
    expect(await blocksOf(item)).toContain("Second version.");
    expect(await blocksOf(item)).not.toContain("First version.");

    // The same report in a later check is not kept twice, and nothing is read for it.
    expect(await noteEdits(env.DB, [x.first], at + DAY)).toBe(0);
    expect(await rereadEditedPosts(testEnv, x.api, at + DAY)).toEqual({});
    expect(x.calls.length).toBe(read);
    expect((await capture(x.first))?.fetched_at).toBe(at);
    // A save of the newer version's address is given the kept copy.
    expect(await xCapture(env.DB, x.api, `https://x.com/adalovelace/status/${x.second}`)).toContain(
      "Second version.",
    );
    expect(x.calls.length).toBe(read);
  });

  it("is read at its newest version also where X answers the old id with the new post", async () => {
    // X's own pages differ on what a lookup by an older version's id gives. Here it gives the
    // newest one, under its own id.
    const first = newPostId();
    const second = newPostId();
    let edited = false;
    const x = fakeX((url) => {
      if (!url.pathname.startsWith("/2/tweets")) return null;
      const post = edited
        ? apiPost(second, "After the edit.", { edit_history_tweet_ids: [first, second] })
        : apiPost(first, "Before the edit.", { edit_history_tweet_ids: [first] });
      return { data: [post], includes: { users: [ADA] } };
    });
    const address = `https://x.com/adalovelace/status/${first}`;
    expect(await xCapture(env.DB, x.api, address)).toContain("Before the edit.");
    edited = true;
    const at = Date.now() + 1_000;
    await noteEdits(env.DB, [first], at);
    expect(await rereadEditedPosts(testEnv, x.api, at)).toEqual({ edited: 1, recaptured: 0 });
    expect((await capture(first))?.thread).toContain("After the edit.");
    expect(JSON.parse((await capture(first))?.post_ids ?? "[]")).toEqual([first, second]);
    expect(await xCapture(env.DB, x.api, address)).toContain("After the edit.");
  });

  it("is kept from X's check, and read again on the step's next run", async () => {
    const x = editedPost("Edited, as the check said.");
    expect(await xCapture(env.DB, x.api, x.address)).toContain("First version.");
    x.edit();
    // Checks other tests left unfinished are not this one's.
    await env.DB.prepare(
      "UPDATE x_compliance_jobs SET status = 'done' WHERE status = 'uploaded'",
    ).run();
    const jobId = `job-${x.first}`;
    const jobs = fakeX((url) => {
      if (url.pathname === "/2/compliance/jobs")
        return {
          data: {
            id: jobId,
            status: "created",
            upload_url: "https://storage.example/upload",
            download_url: "https://storage.example/download",
          },
        } as ApiAnswer;
      if (url.pathname === `/2/compliance/jobs/${jobId}`)
        return { data: { id: jobId, status: "complete" } } as ApiAnswer;
      return null;
    });
    const storage = (async (input: RequestInfo | URL) =>
      String(input).endsWith("/upload")
        ? new Response(null, { status: 200 })
        : new Response(
            `{"id":"${x.first}","action":"rehydrate","reason":"tweet_edited"}\n`,
          )) as typeof fetch;
    const at = Date.now() + 5_000;
    expect(await runXCompliance(testEnv, jobs.api, storage, true, at)).toMatchObject({
      started: 1,
    });
    expect(await runXCompliance(testEnv, jobs.api, storage, false, at + 60_000)).toMatchObject({
      applied: 1,
      captures: 0,
      edits: 1,
    });
    // The copy stays until it is read again: an edit removes nothing.
    expect((await capture(x.first))?.removed_at).toBeNull();
    expect(await rereadEditedPosts(testEnv, x.api, at + 120_000)).toEqual({
      edited: 1,
      recaptured: 0,
    });
    expect((await capture(x.first))?.thread).toContain("Edited, as the check said.");
  });

  it("waits, uncounted, while X is not asked or does not answer, and gives up what X answers without a whole thread", async () => {
    // The day's posts are used up: no read is made, nothing is counted, and the report waits.
    const waiting = editedPost();
    const none = new XApi("token", waiting.fetchImpl, 0);
    expect(await xCapture(env.DB, waiting.api, waiting.address)).toContain("First version.");
    waiting.edit();
    const at = Date.now() + 1_000;
    await noteEdits(env.DB, [waiting.first], at);
    const asked = waiting.calls.length;
    expect(await rereadEditedPosts(testEnv, none, at)).toEqual({});
    expect(waiting.calls.length).toBe(asked);
    expect(await edit(waiting.first)).toEqual({ tries: 0, read_at: null });
    // X is down: asked, and not answered. The same.
    const down = new XApi(
      "token",
      (async () => new Response("no", { status: 503 })) as typeof fetch,
    );
    expect(await rereadEditedPosts(testEnv, down, at + 1)).toEqual({});
    expect(await edit(waiting.first)).toEqual({ tries: 0, read_at: null });
    expect((await capture(waiting.first))?.thread).toContain("First version.");
    // Done with, so that the tests after this one find no report waiting.
    expect(await rereadEditedPosts(testEnv, waiting.api, at + 2)).toMatchObject({ edited: 1 });

    // A thread whose search fails gives the post alone: posts were paid for, and the whole copy
    // that is kept is not replaced by less. Tried once more, then given up.
    const short = editedPost();
    expect(await xCapture(env.DB, short.api, short.address)).toContain("First version.");
    short.edit();
    const broken = new XApi("token", (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/search/all")) return new Response("no", { status: 400 });
      return short.fetchImpl(input);
    }) as typeof fetch);
    await noteEdits(env.DB, [short.first], at);
    for (let tried = 1; tried <= TRIES; tried++) {
      expect(await rereadEditedPosts(testEnv, broken, at + 10 * tried)).toEqual({});
      expect(await edit(short.first)).toEqual({
        tries: tried,
        read_at: tried === TRIES ? at + 10 * tried : null,
      });
    }
    expect((await capture(short.first))?.thread).toContain("First version.");
    // Given up: a later run reads nothing for it.
    const after = short.calls.length;
    expect(await rereadEditedPosts(testEnv, broken, at + 100)).toEqual({});
    expect(short.calls.length).toBe(after);

    // A post X answers for with nothing at all (gone, before its check says so): asked for
    // twice, then left alone, so that it is not asked for on every run.
    const gone = editedPost();
    expect(await xCapture(env.DB, gone.api, gone.address)).toContain("First version.");
    gone.edit();
    const empty = fakeX(() => ({ errors: [{ detail: "Not found" }] }) as ApiAnswer);
    await noteEdits(env.DB, [gone.first], at);
    for (let tried = 1; tried <= TRIES; tried++) {
      expect(await rereadEditedPosts(testEnv, empty.api, at + 200 + tried)).toEqual({});
      expect((await edit(gone.first))?.tries).toBe(tried);
    }
    expect((await edit(gone.first))?.read_at).toBe(at + 200 + TRIES);
    const lookups = empty.calls.length;
    expect(lookups).toBe(TRIES);
    expect(await rereadEditedPosts(testEnv, empty.api, at + 300)).toEqual({});
    expect(empty.calls.length).toBe(lookups);
    expect((await capture(gone.first))?.thread).toContain("First version.");

    // One X says it does not show (its own not-found for the post, #278) is an answer too: asked
    // for twice, then left alone, not read on every run.
    const hidden = editedPost();
    expect(await xCapture(env.DB, hidden.api, hidden.address)).toContain("First version.");
    hidden.edit();
    const notFound = fakeX(() => ({
      errors: [
        {
          title: "Not Found Error",
          type: "https://api.twitter.com/2/problems/resource-not-found",
          resource_id: hidden.first,
        },
      ],
    }));
    await noteEdits(env.DB, [hidden.first], at);
    for (let tried = 1; tried <= TRIES; tried++) {
      expect(await rereadEditedPosts(testEnv, notFound.api, at + 400 + tried)).toEqual({});
      expect((await edit(hidden.first))?.tries).toBe(tried);
    }
    expect((await edit(hidden.first))?.read_at).toBe(at + 400 + TRIES);
    expect(notFound.calls.length).toBe(TRIES);
    expect(await rereadEditedPosts(testEnv, notFound.api, at + 500)).toEqual({});
    expect(notFound.calls.length).toBe(TRIES);
    expect((await capture(hidden.first))?.thread).toContain("First version.");
  });

  it("reads the kept copies once a run, however many reports wait", async () => {
    // The table of kept posts is everyone's and only grows, and reports wait through every run
    // for as long as X is at a limit: so a run reads it once, not once a report.
    const one = editedPost();
    const posts = [one, editedPost(), editedPost(), editedPost()];
    for (const post of posts) {
      expect(await xCapture(env.DB, post.api, post.address)).toContain("First version.");
      post.edit();
    }
    let scans = 0;
    const counting = new Proxy(env.DB, {
      get(target, name) {
        if (name === "prepare")
          return (sql: string) => {
            if (/FROM x_captures WHERE removed_at IS NULL\s+AND \(all_ids LIKE/.test(sql)) scans++;
            return target.prepare(sql);
          };
        const value = Reflect.get(target, name);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const at = Date.now() + 1_000;
    expect(
      await noteEdits(
        counting,
        posts.map((post) => post.first),
        at,
      ),
    ).toBe(4);
    expect(scans).toBe(1);
    // The day's posts are used up, so every report waits: four of them, more than a run reads.
    const none = new XApi("token", one.fetchImpl, 0);
    for (let run = 1; run <= 2; run++) {
      scans = 0;
      expect(await rereadEditedPosts({ ...testEnv, DB: counting }, none, at + run)).toEqual({});
      expect(scans).toBe(1);
    }
    for (const post of posts) expect(await edit(post.first)).toEqual({ tries: 0, read_at: null });
    // An id that only begins as a kept one does holds nothing, and a word that is no id is not
    // asked about at all: it would be a pattern of its own.
    scans = 0;
    expect(await noteEdits(counting, [one.first.slice(0, -1)], at)).toBe(0);
    expect(scans).toBe(1);
    expect(await noteEdits(counting, ["%", `${one.first}%`, ""], at)).toBe(0);
    expect(scans).toBe(1);
    // No report waits: the table is not read at all.
    await env.DB.prepare("UPDATE x_edits SET read_at = 0 WHERE read_at IS NULL").run();
    scans = 0;
    expect(await rereadEditedPosts({ ...testEnv, DB: counting }, none, at + 3)).toEqual({});
    expect(scans).toBe(0);
  });

  it("is read once for two reports of one kept thread", async () => {
    // Its first version's id, and the second's, which the copy holds only once it was read
    // again: both reports are done with by the one read.
    const x = editedPost();
    expect(await xCapture(env.DB, x.api, x.address)).toContain("First version.");
    x.edit();
    const at = Date.now() + 1_000;
    expect(await noteEdits(env.DB, [x.first], at)).toBe(1);
    await env.DB.prepare("INSERT INTO x_edits (post_id, reported_at) VALUES (?, ?)")
      .bind(x.second, at + 1)
      .run();
    const asked = x.calls.length;
    expect(await rereadEditedPosts(testEnv, x.api, at + 2)).toMatchObject({ edited: 1 });
    const read = x.calls.length;
    expect(read).toBeGreaterThan(asked);
    expect(await edit(x.first)).toEqual({ tries: 0, read_at: at + 2 });
    expect(await edit(x.second)).toEqual({ tries: 0, read_at: at + 2 });
    expect(await rereadEditedPosts(testEnv, x.api, at + 3)).toEqual({});
    expect(x.calls.length).toBe(read);
  });
});
