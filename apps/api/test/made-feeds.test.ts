/**
 * Making a feed of a page that has none (issue #154, decision 1012): what Subscribe asks for, and
 * what the admin does with the feeds that were made.
 */
import { env } from "cloudflare:test";
import { isFailed, isRefused, SourceDiscovery } from "@library/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Actor, actorOf } from "../src/admin-audit";
import {
  changeFeed,
  managedFeed,
  managedFeeds,
  previewFeed,
  removeFeed,
  repairFeed,
  runFeed,
  setFeedPaused,
} from "../src/admin-feeds";
import { DAY_RECIPES, tendFeeds, useFeeds } from "../src/made-feeds";
import { StandInFeeds } from "./feeds";
import { call, createUser, resetModels, testEnv } from "./helpers";
import type { FakeGateway } from "./models";

const PAGE = "https://quiet.example.com/writing";
const HTML = `<!doctype html><html><head><title>Writing</title></head><body><ul>
<li class="post"><a href="/a">First essay</a><time>December 3, 2026</time></li>
<li class="post"><a href="/b">Second essay</a></li></ul></body></html>`;
const RECIPE = { entry: "li.post", link: "a", title: null, date: "time", summary: null };

let feeds: StandInFeeds;
let gateway: FakeGateway;
beforeEach(() => {
  feeds = new StandInFeeds();
  feeds.pages[PAGE] = HTML;
  useFeeds(feeds);
  gateway = resetModels();
});
afterEach(() => useFeeds(new StandInFeeds()));

/** The model's replies in turn, the last one again after that. */
function replies(...texts: (string | object)[]) {
  const said = texts.map((t) => (typeof t === "string" ? t : JSON.stringify(t)));
  const runner = gateway.runner;
  gateway.runner = async (model, body, workload, route) => {
    if (workload !== "recipe") return runner(model, body, workload, route);
    gateway.calls.push({ model, body: body as Record<string, unknown>, workload });
    const content = said.length > 1 ? said.shift() : said[0];
    return {
      choices: [{ message: { role: "assistant", content } }],
      usage: { prompt_tokens: 3000, completion_tokens: 60 },
    };
  };
}

const ask = (cookie: string, address = PAGE, kind = "feed") =>
  call("/sources/make", {
    method: "POST",
    cookie,
    body: JSON.stringify({ kind, settings: { address } }),
  });
async function make(cookie: string, address = PAGE) {
  const response = await ask(cookie, address);
  expect(response.status).toBe(200);
  return SourceDiscovery.parse(await response.json());
}

describe("a feed whose page was laid out anew (#1167)", () => {
  /** A feed of the page whose recipe finds nothing any more. */
  const broken = async (entryUrl: string) => {
    const made = await feeds.make({
      pageUrl: PAGE,
      title: "Writing",
      recipe: { ...RECIPE, entry: ".old" },
      entries: [{ url: entryUrl, title: "First essay", published: 5, summary: null }],
    });
    const kept = await feeds.feed(made.id);
    feeds.kept.set(made.id, { ...kept, problem: "empty", failingSince: 1 } as never);
    feeds.calls = [];
    return made.id;
  };

  it("gets a new recipe from who asks for it next, and stays the same feed", async () => {
    replies(RECIPE);
    const id = await broken("https://quiet.example.com/a");
    const { cookie } = await createUser();
    expect((await make(cookie)).sources).toMatchObject([
      { settings: { address: `https://feeds.test/${id}.atom` } },
    ]);
    expect(feeds.calls.at(-1)).toMatchObject(["make", { repairs: id, recipe: RECIPE }]);
    feeds.kept.set(id, { ...(await feeds.feed(id)), state: "paused" } as never);
    expect(await make(cookie)).toEqual({
      sources: [],
      problem: "The feed of this page is stopped, so it cannot be followed now.",
    });
  });

  it("is mended by the app itself, for no member, when the recipe finds what it held", async () => {
    replies(RECIPE);
    const spent = () =>
      env.DB.prepare("SELECT COALESCE(SUM(micro_eur), 0) AS n FROM spend_months").first<number>(
        "n",
      );
    const calls = () =>
      env.DB.prepare(
        "SELECT COALESCE(SUM(value), 0) AS n FROM stat_days WHERE metric = 'upkeep.recipe.calls'",
      ).first<number>("n");
    const rows = () => env.DB.prepare("SELECT COUNT(*) AS n FROM usage").first<number>("n");
    const before = [await spent(), await calls(), await rows()] as number[];
    expect(await tendFeeds(testEnv)).toEqual({ failing: 0 });
    const id = await broken("https://quiet.example.com/a/");
    feeds.sick = { failing: 2, repair: id };
    expect(await tendFeeds(testEnv)).toEqual({ failing: 2, mended: 1 });
    expect(feeds.calls).toEqual([["change", id, { title: "", recipe: RECIPE }]]);
    expect(await spent()).toBeGreaterThan(before[0] as number);
    expect(await calls()).toBe((before[1] as number) + 1);
    expect(await rows()).toBe(before[2]);
  });

  it("is left to the admin when the new recipe finds another list, or none", async () => {
    const id = await broken("https://quiet.example.com/old-piece");
    feeds.sick = { failing: 1, repair: id };
    replies(RECIPE);
    expect(await tendFeeds(testEnv)).toEqual({ failing: 1, unmended: 1 });
    replies({ entry: null });
    expect(await tendFeeds(testEnv)).toEqual({ failing: 1, unmended: 1 });
    feeds.pages[PAGE] = { problem: "gone" };
    expect(await tendFeeds(testEnv)).toEqual({ failing: 1, unmended: 1 });
    expect(feeds.calls).toEqual([]);
  });
});

describe("making a feed of a page", () => {
  it("shows its entries first, and the subscription is one like any other", async () => {
    replies(RECIPE);
    const { id, cookie } = await createUser();
    const answer = await make(cookie, "quiet.example.com/writing");
    expect(answer).toEqual({
      problem: null,
      sources: [
        {
          settings: { address: "https://feeds.test/feed-1.atom" },
          title: "The page's name",
          detail: "Made from quiet.example.com",
          latest: [
            { title: "First essay", publishedAt: Date.UTC(2026, 11, 3) },
            { title: "Second essay", publishedAt: 999 },
          ],
          self: false,
          sourceId: null,
        },
      ],
    });
    // Booked to the member, once; and the feeds Worker is told nothing of them.
    const { results } = await env.DB.prepare("SELECT workload FROM usage WHERE user_id = ?")
      .bind(id)
      .all();
    expect(results).toEqual([{ workload: "recipe" }]);
    expect(JSON.stringify(feeds.calls)).not.toContain(id);
    const subscribed = await call("/sources", {
      method: "POST",
      cookie,
      body: JSON.stringify({ kind: "feed", settings: answer.sources[0]?.settings }),
    });
    expect(subscribed.status).toBe(201);
    const source = (await subscribed.json()) as { id: string };
    // The page's feed is used again, without a model, by this member and by any other.
    expect((await make(cookie)).sources[0]?.sourceId).toBe(source.id);
    const other = await createUser();
    expect((await make(other.cookie)).sources[0]).toMatchObject({
      settings: answer.sources[0]?.settings,
      sourceId: null,
    });
    expect(gateway.callsFor("recipe")).toHaveLength(1);
  });

  it("tries a second time, told what went wrong, and then says there is no list", async () => {
    replies({ ...RECIPE, entry: ".nothing" }, RECIPE);
    const { cookie } = await createUser();
    expect((await make(cookie)).sources).toHaveLength(1);
    const [first, second] = gateway.callsFor("recipe").map((c) => JSON.stringify(c.body));
    expect(first).toContain("First essay");
    expect(second).toContain("it found no entries with a link and a title");

    feeds.pages["https://quiet.example.com/about"] = "<html><body><p>Me</p></body></html>";
    replies("There is none.", { entry: "p" });
    const none = await make(cookie, "https://quiet.example.com/about");
    expect(none.sources).toEqual([]);
    expect(none.problem).toContain("No list of articles was found on this page.");
    // A model that says there is no list is taken at its word.
    gateway.calls = [];
    replies({ entry: null });
    expect((await make(cookie, "https://quiet.example.com/about")).problem).toBe(none.problem);
    expect(gateway.callsFor("recipe")).toHaveLength(1);
  });

  it("says why a page cannot be used, without asking a model", async () => {
    const { cookie } = await createUser();
    feeds.pages["https://closed.example.com/"] = { problem: "robots" };
    expect(await make(cookie, "https://closed.example.com/")).toEqual({
      sources: [],
      problem: "The site asks not to be read by apps, so no feed can be made of it.",
    });
    expect((await make(cookie, "https://quiet.example.com/none")).problem).toBe(
      "There is no page at this address.",
    );
    expect(gateway.callsFor("recipe")).toEqual([]);
    expect((await ask(cookie, "http://127.0.0.1/")).status).toBe(422);
    expect((await ask(cookie, PAGE, "nope")).status).toBe(422);
    expect((await call("/sources/make", { method: "POST", body: "{}" })).status).toBe(401);
  });

  it("answers a failing model or service in the app's words, and logs no address", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { cookie } = await createUser();
      gateway.runner = async () => {
        throw new Error(`no answer about ${PAGE}`);
      };
      expect(await make(cookie)).toEqual({
        sources: [],
        problem: "The feed could not be made just now. Try again later.",
      });
      expect(JSON.stringify(warned.mock.calls)).not.toContain("quiet.example.com");
    } finally {
      warned.mockRestore();
    }
  });

  it("writes so many recipes a day for one member, who still gets the feeds there are", async () => {
    replies(RECIPE);
    const { id, cookie } = await createUser();
    const booked = (at: number) =>
      env.DB.batch(
        Array.from({ length: DAY_RECIPES }, () =>
          env.DB.prepare(
            "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'recipe', 'standard', 1, 1, 1, ?)",
          ).bind(crypto.randomUUID(), id, at),
        ),
      );
    await booked(Date.now() - 25 * 3600_000);
    expect((await make(cookie)).sources).toHaveLength(1);
    await booked(Date.now());
    gateway.calls = [];
    const other = "https://other.example.com/writing";
    feeds.pages[other] = HTML;
    expect(await make(cookie, other)).toEqual({
      sources: [],
      problem: "You have made as many feeds as one day allows. Make this one tomorrow.",
    });
    expect(gateway.callsFor("recipe")).toEqual([]);
    expect((await make(cookie)).sources).toHaveLength(1);
    // Another member's day is their own.
    expect((await make((await createUser()).cookie, other)).sources).toHaveLength(1);
  });

  it("waits for next month once the member's allowance is used", async () => {
    replies(RECIPE);
    const { id, cookie } = await createUser();
    await env.DB.prepare(
      "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'agent', 'standard', 1, 1, 900000000, ?)",
    )
      .bind(crypto.randomUUID(), id, Date.now())
      .run();
    const response = await ask(cookie);
    expect(response.status).toBe(429);
    expect(gateway.callsFor("recipe")).toEqual([]);
  });
});

describe("the admin's side of the feeds", () => {
  let actor: Actor;
  let id: string;
  beforeEach(async () => {
    actor = await actorOf(env.DB, (await createUser("Keeper of feeds")).id, "portal");
    id = (await feeds.make({ pageUrl: PAGE, title: "Writing", recipe: RECIPE, entries: [] })).id;
    feeds.calls = [];
  });
  const log = async () =>
    (
      await env.DB.prepare(
        "SELECT action, subject, before, after FROM admin_audit WHERE admin_id = ? ORDER BY seq",
      )
        .bind(actor.id)
        .all<{ action: string; subject: string; before: string | null; after: string | null }>()
    ).results.map((r) => [
      r.action,
      r.subject,
      JSON.parse(r.before ?? "null"),
      JSON.parse(r.after ?? "null"),
    ]);

  it("records every change by the feed's id, and names no page", async () => {
    const next = { ...RECIPE, date: null };
    await changeFeed(testEnv, actor, id, { title: "Essays", recipe: next });
    await setFeedPaused(testEnv, actor, id, true);
    await runFeed(testEnv, actor, id);
    expect(await removeFeed(testEnv, actor, id)).toEqual({ ok: true });
    expect(feeds.calls.map((c) => c[0])).toEqual(["change", "setPaused", "run", "remove"]);
    const records = await log();
    expect(records).toEqual([
      ["feed.change", id, { recipe: RECIPE }, { recipe: next, renamed: true }],
      ["feed.pause", id, { paused: false }, { paused: true }],
      ["feed.run", id, null, null],
      ["feed.remove", id, { recipe: next }, null],
    ]);
    expect(JSON.stringify(records)).not.toMatch(/quiet\.example|Essays|Writing/);
  });

  it("records that a feed got another name, and only then", async () => {
    for (const title of ["Essays", " Essays ", ""])
      await changeFeed(testEnv, actor, id, { title, recipe: RECIPE });
    expect((await log()).map(([, , before, after]) => [before, after])).toEqual([
      [{ recipe: RECIPE }, { recipe: RECIPE, renamed: true }],
      [{ recipe: RECIPE }, { recipe: RECIPE }],
      [{ recipe: RECIPE }, { recipe: RECIPE }],
    ]);
  });

  it("changes and records nothing for a feed that is gone or a recipe that is none", async () => {
    for (const answer of [
      await changeFeed(testEnv, actor, "gone", { title: "", recipe: RECIPE }),
      await changeFeed(testEnv, actor, id, { title: "", recipe: { link: "a" } }),
      await changeFeed(testEnv, actor, id, null),
      await previewFeed(testEnv, id, { entry: "" }),
      await previewFeed(testEnv, "gone", RECIPE),
      await repairFeed(testEnv, actor, "gone"),
      await setFeedPaused(testEnv, actor, "gone", true),
      await runFeed(testEnv, actor, "gone"),
      await removeFeed(testEnv, actor, "gone"),
    ])
      expect(isFailed(answer)).toBe(true);
    expect(feeds.calls).toEqual([]);
    expect(await log()).toEqual([]);
  });

  it("says that the Worker is away, and that a change it did not take may not be made", async () => {
    const broken = async (): Promise<never> => {
      throw new Error("the feeds broke at https://quiet.example.com/writing");
    };
    // It reads, and breaks at the change: the record is there already, so a second one follows.
    for (const method of ["change", "setPaused", "run", "remove"] as const) feeds[method] = broken;
    for (const answer of [
      await changeFeed(testEnv, actor, id, { title: "", recipe: RECIPE }),
      await setFeedPaused(testEnv, actor, id, true),
      await runFeed(testEnv, actor, id),
      await removeFeed(testEnv, actor, id),
    ])
      expect(answer).toMatchObject({ kind: "away" });
    const records = await log();
    expect(records.map(([action, subject, , after]) => [action, subject, after])).toEqual(
      [
        ["feed.change", { recipe: RECIPE }],
        ["feed.pause", { paused: true }],
        ["feed.run", null],
        ["feed.remove", null],
      ].flatMap(([action, after]) => [
        [action, id, after],
        ["feed.unanswered", id, { asked: action }],
      ]),
    );
    // It answers nothing at all: nothing was asked for, so nothing is recorded.
    for (const method of ["list", "feed", "page", "preview"] as const) feeds[method] = broken;
    for (const answer of [
      await managedFeeds(testEnv),
      await managedFeed(testEnv, id),
      await previewFeed(testEnv, id, RECIPE),
      await repairFeed(testEnv, actor, id),
      await runFeed(testEnv, actor, id),
    ])
      expect(answer).toMatchObject({ kind: "away" });
    expect(await log()).toEqual(records);
  });

  it("repairs with a model: the new recipe is shown with what it finds, and not saved", async () => {
    replies(RECIPE);
    feeds.kept.set(id, {
      ...(await feeds.feed(id)),
      recipe: { ...RECIPE, entry: ".old" },
    } as never);
    const answer = await repairFeed(testEnv, actor, id);
    if (isRefused(answer) || isFailed(answer)) throw new Error("not repaired");
    expect(answer.recipe).toEqual(RECIPE);
    expect(answer.preview).toMatchObject({ entries: [{ title: "First essay" }, {}] });
    expect(JSON.stringify(gateway.callsFor("recipe")[0]?.body)).toContain(".old");
    expect((await feeds.feed(id))?.recipe.entry).toBe(".old");
    expect(await log()).toEqual([["feed.repair", id, null, null]]);
  });
});
