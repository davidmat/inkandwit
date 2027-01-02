/**
 * The operations pages (part 4 of #737): what cannot be taken back is asked twice (#762), a feeds
 * Worker that is away (#765), Statistics beside the period before and as a file (#766), and the
 * portal's words for the models (#767).
 */
import { describe, expect, it } from "vitest";
import { FEATURES, JOBS } from "../src/words";
import { signedIn } from "./portal";
import { demoStatistics } from "./statistics-demo";

type Portal = Awaited<ReturnType<typeof signedIn>>;
const EMBED = { other: "1", name: "@cf/other", dimensions: "1024" };

/** What cannot be taken back: its form, the call it makes, and what the page must say is lost. */
const FINAL: {
  path: string;
  form?: Record<string, string>;
  call: string;
  page: string;
  says: string;
  ready?: (portal: Portal) => unknown;
}[] = [
  {
    path: "/letters/check/drop",
    call: "dropLetters",
    page: "/app-health",
    says: "for good: the work is never done",
  },
  {
    path: "/stores/move",
    form: { who: "mine" },
    call: "askMoves",
    page: "/stores",
    says: "Move it for good",
  },
  {
    path: "/stores/move",
    form: { who: "next" },
    call: "askMoves",
    page: "/stores",
    says: "Move 10 libraries for good",
    ready: ({ library }) => {
      library.storeState = { ...library.storeState, mine: "own" };
    },
  },
  {
    path: "/app-review",
    form: { what: "close" },
    call: "closeReview",
    page: "/app-review",
    says: "Delete the demo account with all that is in it",
    ready: ({ post }) => post("/app-review", { what: "open" }),
  },
  {
    path: "/app-review",
    form: { what: "open" },
    call: "openReview",
    page: "/app-review",
    says: "End the password Apple was given",
    ready: ({ post }) => post("/app-review", { what: "open" }),
  },
  {
    path: "/shared-work",
    form: { address: "https://example.com/a", removed: "1" },
    call: "setSharedRemoved",
    page: "/shared-work",
    says: "Delete all work made from this address for good",
  },
  {
    path: "/models/embed",
    form: EMBED,
    call: "setModel",
    page: "/models",
    says: "Embed every library again",
  },
  { path: "/models/embed/reset", call: "resetModel", page: "/models", says: "is paid for" },
  {
    path: "/iphone-app",
    form: { oldest: "1.0" },
    call: "setOldestApp",
    page: "/iphone-app",
    says: "Stop serving every version before it",
  },
  {
    path: "/feeds/feed-1/delete",
    call: "removeFeed",
    page: "/feeds/feed-1",
    says: "Delete this feed for everyone",
  },
  {
    path: "/reports/rep-2/answer",
    form: { what: "fixed", words: "" },
    call: "answerReport",
    page: "/reports/rep-2",
    says: "End the share with this answer",
  },
];

describe("what cannot be taken back", () => {
  it("is done only with its box ticked, and its box says what is lost", async () => {
    for (const { path, form, call, page, says, ready } of FINAL) {
      const portal = await signedIn();
      await ready?.(portal);
      const made = () => portal.library.calls.filter(([name]) => name === call).length;
      const before = made();
      const html = (await (await portal.get(page)).text()).replace(/\s+/g, " ");
      expect(html, `${path}: ${call}`).toContain(says);
      const unsure = await portal.post(path, form);
      expect([303, 400], path).toContain(unsure.status);
      // No refusal is silent where something was typed, and no redirect claims a change.
      expect(unsure.headers.get("Location") ?? "", path).not.toContain("done=");
      if (unsure.status === 400)
        expect(await unsure.text(), path).toContain("tick the box to say that you are sure");
      expect(made(), `${path} without the box`).toBe(before);
      await portal.post(path, { ...form, sure: "1" });
      expect(made(), `${path} with the box`).toBe(before + 1);
    }
  });

  it("asks nothing where nothing is lost", async () => {
    const { library, post } = await signedIn();
    for (const [path, form] of [
      ["/letters/enrich/resend", {}],
      ["/shared-work", { address: "https://example.com/a", removed: "0" }],
      ["/iphone-app", { oldest: "" }],
      ["/models/agent/reset", {}],
      ["/app-review", { what: "open" }],
    ] as const)
      await post(path, form);
    expect(library.calls.map(([name]) => name)).toEqual(
      expect.arrayContaining([
        "resendLetters",
        "setSharedRemoved",
        "setOldestApp",
        "resetModel",
        "openReview",
      ]),
    );
  });

  it("keeps what was typed, and Delete away from Send again", async () => {
    const { get, post } = await signedIn();
    expect(await (await post("/models/embed", EMBED)).text()).toContain('value="@cf/other"');
    expect(await (await post("/iphone-app", { oldest: "1.0" })).text()).toContain('value="1.0"');
    const html = await (await get("/app-health")).text();
    for (const cell of html.match(/<td[^>]*>.*?<\/td>/gs) ?? [])
      expect(cell.includes("/resend") && cell.includes("/drop")).toBe(false);
  });
});

describe("a feeds Worker that is away", () => {
  it("is said on the pages of Feeds, with the way to Health", async () => {
    const { library, get } = await signedIn();
    library.feedsAway = true;
    for (const path of ["/feeds", "/feeds/feed-1"]) {
      const answer = await get(path);
      expect(answer.status, path).toBe(503);
      const html = await answer.text();
      expect(html).toContain('<a href="/feeds" aria-current="page">Feeds</a>');
      expect(html).toContain("own Worker does not answer");
      expect(html).toContain('<a href="/app-health">Health</a>');
    }
  });

  it("is said when it did not take a change", async () => {
    const { library, post } = await signedIn();
    const away = { error: "The feeds' own Worker does not answer.", kind: "away" } as const;
    library.runFeed = async () => away;
    library.setFeedPaused = async () => away;
    library.removeFeed = async () => away;
    for (const [path, form] of [
      ["run", {}],
      ["pause", { paused: "1" }],
      ["delete", { sure: "1" }],
    ] as const) {
      const answer = await post(`/feeds/feed-1/${path}`, form);
      expect(answer.status, path).toBe(503);
      expect(await answer.text(), path).toContain("own Worker does not answer");
    }
  });
});

describe("Statistics", () => {
  it("leads from its top to every heading", async () => {
    const { library, get } = await signedIn();
    library.figures = (days) => demoStatistics(days, Date.now());
    const html = await (await get("/statistics")).text();
    const ids = [...html.matchAll(/<h2 id="([^"]+)"/g)].map(([, id]) => id);
    const contents = html.match(/<nav class="contents".*?<\/nav>/s)?.[0] ?? "";
    expect(ids.length).toBeGreaterThan(9);
    expect([...contents.matchAll(/href="#([^"]+)"/g)].map(([, id]) => id)).toEqual(ids);
  });

  it("says how the six figures compare with the period before, and when it cannot", async () => {
    const { library, get } = await signedIn();
    const told = async (days: number) => {
      const html = await (await get(`/statistics?days=${days}`)).text();
      const tiles = html.match(/<div class="grid tiles">.*?<h2/s)?.[0] ?? "";
      return { html, n: tiles.match(/(Up|Down) from [^<]+|The same as before/g)?.length ?? 0 };
    };
    library.figures = (days) => demoStatistics(days, Date.now());
    expect((await told(30)).n).toBe(6);
    const none = await told(90);
    expect(none.n).toBe(0);
    expect(none.html).toContain("Nothing is compared with the 90 days before these");
    library.figures = (days) => {
      const stats = demoStatistics(days, Date.now());
      const saved = (stats.figures["items.saved"] ?? []).reduce((a, b) => a + b, 0);
      return {
        ...stats,
        before: { sums: { "items.saved": saved + 5, "spend.agent": 1_000_000 }, members: 2 },
      };
    };
    const { html } = await told(7);
    expect(html).toContain("Up from 2<");
    expect(html).toMatch(/Down from \d/);
    expect(html).toContain("Up from €1.00");
  });

  it("gives its days as a file of sums, asked for with a form", async () => {
    const { library, get, post } = await signedIn();
    library.figures = (days) => demoStatistics(days, Date.now());
    const answer = await post("/statistics/download", { days: "7" });
    expect(library.calls.filter(([name]) => name === "downloadStatistics")).toEqual([
      ["downloadStatistics", 7],
    ]);
    expect(answer.headers.get("Content-Type")).toContain("text/csv");
    expect(answer.headers.get("Content-Disposition")).toContain("ink-and-wit-7-days.csv");
    const [head, ...lines] = (await answer.text()).trimEnd().split("\r\n");
    expect(head).toBe(
      "Day (UTC),Counted,Members,Used their library,Items saved,Stages done,Stages failed,Runs,Calls booked,Spent (EUR)",
    );
    expect(lines).toHaveLength(7);
    for (const line of lines)
      expect(line).toMatch(/^\d{4}-\d\d-\d\d,(whole|so far),(\d+,){7}\d+\.\d{4}$/);
    expect(lines[0]).toContain("so far");
    expect((await get("/statistics/download")).status).toBe(404);
  });
});

describe("the portal's words", () => {
  it("hold no name the product dropped (decisions 223, 1182 and 1183)", () => {
    const words = JSON.stringify([
      FEATURES,
      Object.values(JOBS).map(({ name, does }) => [name, does]),
    ]);
    // "Queues again" is what a job does to the pipeline's queue, which is no name of a place.
    for (const dropped of [/\bthe queue\b/i, /concept page/i, /\bPeriodicals?\b/i, /\bStacks\b/i])
      expect(words).not.toMatch(dropped);
  });
});
