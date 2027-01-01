/**
 * The frame of the portal and its first page: the menu and what it says waits (#744), what is
 * wrong now (#745), the page a sign-in goes back to (#748), and times as ages (#749).
 */
import { env } from "cloudflare:test";
import { isRefused, type PortalNow } from "@library/schema";
import { describe, expect, it } from "vitest";
import { stateCookie } from "../src/auth";
import { age, minute } from "../src/format";
import { app } from "../src/index";
import { Library } from "./library";
import { signedIn } from "./portal";

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#39;", "'")
    .replace(/\s+/g, " ")
    .replace(/ ([.,:])/g, "$1");
/** The lines of the block at the top of the Overview, each as its words and its link. */
const needs = (html: string) => {
  const block = /<section class="card needs".*?<\/section>/s.exec(html)?.[0] ?? "";
  return {
    title: /<h2[^>]*>(.*?)<\/h2>/.exec(block)?.[1],
    lines: [...block.matchAll(/<li>(.*?)<\/li>/gs)].map(([, line = ""]) => ({
      says: text(line).trim(),
      href: /<a href="([^"]+)"/.exec(line)?.[1],
    })),
    block: text(block),
  };
};
const WELL: PortalNow = {
  troubles: [],
  lookedAt: Date.now(),
  failing: [],
  spend: { spentEur: 12, ceilingEur: 150 },
  letters: 0,
  failedMoves: 0,
  limits: [],
};

describe("the menu", () => {
  it("groups the pages, and counts what waits beside four of them", async () => {
    const { get, library } = await signedIn();
    const html = await (await get("/members")).text();
    const menu = /<nav class="side".*?<\/nav>/s.exec(html)?.[0] ?? "";
    expect([...menu.matchAll(/<p id="menu-\d">([^<]+)</g)].map((m) => m[1])).toEqual([
      "People",
      "Use",
      "The app",
      "Record",
    ]);
    expect(menu).toContain('<a href="/members" aria-current="page">Members</a>');
    const words = text(menu);
    expect(words).toContain("Requests 2 waiting");
    expect(words).toContain("Reports 2 waiting");
    expect(words).toContain("Data requests 2 waiting");
    expect(words).toContain("Health 3 waiting");
    // The closed line of a phone names the page and sums them up.
    expect(words).toContain("Menu 9 waiting");

    library.requestList = [];
    library.reportList = [];
    library.dataRequestList = [];
    library.now = { ...WELL, troubles: null };
    const quiet = await (await get("/members")).text();
    expect(quiet).not.toContain('class="count"');
  });

  it("counts again on a page that answers a form", async () => {
    const { post, library } = await signedIn();
    const real = library.approveRequest.bind(library);
    library.mail = false;
    library.approveRequest = async (token, id) => {
      const answer = await real(token, id);
      library.requestList = library.requestList.filter((request) => request.id !== id);
      return answer;
    };
    const html = await (await post("/requests/req-1/approve")).text();
    expect(text(html)).toContain("Requests 1 waiting");
  });

  it("opens with an API that does not count yet", async () => {
    const { get, library } = await signedIn();
    const real = library.session.bind(library);
    library.session = async (token) => {
      const visit = await real(token);
      return visit && ({ id: visit.id, name: visit.name } as typeof visit);
    };
    const page = await get("/members");
    expect(page.status).toBe(200);
    expect(await page.text()).not.toContain('class="count"');
  });
});

describe("what is wrong now", () => {
  it("has a line for each thing, with the page that says more", async () => {
    const { get } = await signedIn();
    const { title, lines } = needs(await (await get("/")).text());
    expect(title).toBe("Needs you");
    expect(lines.map(({ href }) => href)).toEqual([
      "/jobs#retention",
      "/app-health",
      "/app-health#letters",
      "/integrations#websearch",
      "/fair-use",
      "/stores",
      "/statistics#capacity",
      "/data-requests",
      "/reports",
      "/requests",
    ]);
    const says = lines.map((line) => line.says);
    expect(says[0]).toContain(
      "A scheduled step keeps failing, or does not get its turn: Retention.",
    );
    expect(says[1]).toContain("There is no good backup of the last 36 hours.");
    expect(says[2]).toContain("3 pieces of work failed for a whole day");
    expect(says[3]).toContain("Web search fails at every call, the first time 5 hours ago.");
    expect(says[4]).toContain(
      "€220.85 of €150.00: every account is held as at its whole allowance.",
    );
    expect(says[5]).toContain("The move of 1 library into its store failed.");
    expect(says[6]).toContain("The database is at 56% of its limit.");
    expect(says[7]).toContain("2 requests about personal data wait for your answer, 1 past");
    expect(says[8]).toContain("2 pages are shared");
    expect(says[9]).toContain("2 requests for an invitation wait");
  });

  it("says that all is well, and when the keeper looked, when there is nothing", async () => {
    const { get, library } = await signedIn();
    library.now = WELL;
    library.requestList = [];
    library.reportList = [];
    library.dataRequestList = [];
    const { title, lines, block } = needs(await (await get("/")).text());
    expect(title).toBe("All is well");
    expect(lines).toEqual([]);
    expect(block).toContain("The keeper looked just now.");
  });

  it("says so when what waits for an answer could not be counted", async () => {
    const { library, token, get } = await signedIn();
    const whole = await library.overview(token);
    if (isRefused(whole)) throw new Error("refused");
    library.overview = async () =>
      ({ ...whole, waitingRequests: null, openReports: null, dataRequests: null }) as never;
    const page = await get("/");
    expect(page.status).toBe(200);
    const said = needs(await page.text()).lines.map(({ says }) => says);
    expect(said.filter((says) => says.startsWith("Not known"))).toHaveLength(3);
  });

  it("says what could not be read, and still opens", async () => {
    const { get, library } = await signedIn();
    library.now = {
      troubles: null,
      lookedAt: null,
      failing: null,
      spend: null,
      letters: null,
      failedMoves: null,
      limits: null,
    };
    const page = await get("/");
    expect(page.status).toBe(200);
    const { title, lines, block } = needs(await page.text());
    expect(title).toBe("Needs you");
    expect(lines.filter(({ says }) => says.startsWith("Not known"))).toHaveLength(6);
    expect(block).toContain("The keeper did not answer");
    expect(block).not.toContain("The keeper looked");
  });

  it("names the month's spending from 70% of the ceiling", async () => {
    const { get, library } = await signedIn();
    for (const [spentEur, said] of [
      [104, false],
      [106, true],
    ] as const) {
      library.now = { ...WELL, spend: { spentEur, ceilingEur: 150 } };
      const { block } = needs(await (await get("/")).text());
      expect(block.includes("This month's spending is"), String(spentEur)).toBe(said);
    }
  });
});

describe("the page a sign-in goes back to", () => {
  /** Opens an address signed out and follows the sign-in to where it would send the browser. */
  async function landsOn(path: string) {
    const library = new Library();
    const ask = (to: string, cookie = "") =>
      app.request(
        new URL(to, env.ADMIN_ORIGIN).href,
        { redirect: "manual", headers: { Cookie: cookie } },
        { ...env, LIBRARY: library } as unknown as Env,
      );
    const door = path.startsWith("/sign-in") ? path : (await ask(path)).headers.get("Location");
    const start = await ask(door ?? "");
    const api = new URL(start.headers.get("Location") ?? "");
    // The API is told the state and not the page.
    expect([...api.searchParams.keys()]).toEqual(["state"]);
    const state = api.searchParams.get("state") ?? "";
    const cookie = start.headers.getSetCookie()[0]?.split(";")[0] ?? "";
    expect(cookie.startsWith(`${stateCookie(env)}=`)).toBe(true);
    const back = await ask(`/auth?ticket=${library.ticket(state)}&state=${state}`, cookie);
    expect(back.status).toBe(200);
    const html = await back.text();
    const to = /content="0;url=([^"]*)"/.exec(html)?.[1];
    expect(html).toContain(`<a class="button primary" href="${to}">`);
    return to;
  }

  it("is the one that was opened signed out, without what a change had said", async () => {
    expect(await landsOn("/app-health")).toBe("/app-health");
    expect(await landsOn("/members?from=500")).toBe("/members?from=500");
    expect(await landsOn("/reports/rep-2")).toBe("/reports/rep-2");
    expect(await landsOn("/invites?done=invite-withdrawn")).toBe("/invites");
  });

  it("is the Overview for what is no page of the portal, or another site", async () => {
    for (const to of [
      "/nothing-here",
      "/sign-in",
      "/auth",
      "/health",
      "https://elsewhere.example/members",
      "//elsewhere.example/members",
      "/\\elsewhere.example/members",
      "/.//elsewhere.example",
      "/\t/elsewhere.example/members",
      "members",
      "javascript:alert(1)",
      `/members?from=${"1".repeat(600)}`,
    ])
      expect(await landsOn(`/sign-in?to=${encodeURIComponent(to)}`), to).toBe("/");
    expect(await landsOn("/nothing-here")).toBe("/");
  });
});

describe("a time", () => {
  const NOW = Date.UTC(2027, 0, 20, 12);
  it("reads as its age within a week, and as itself before and after", () => {
    const ago = (ms: number) => age(NOW - ms, NOW);
    expect(ago(20_000)).toBe("just now");
    expect(ago(60_000)).toBe("1 minute ago");
    expect(ago(3600_000)).toBe("1 hour ago");
    expect(ago(86_400_000)).toBe("1 day ago");
    expect(ago(7 * 86_400_000 - 1)).toBe("6 days ago");
    expect(ago(30 * 86_400_000)).toBeNull();
    expect(ago(-3600_000)).toBeNull();
  });

  it("keeps its exact moment on the page", async () => {
    const { get, library } = await signedIn();
    const [entry] = library.log;
    if (!entry) throw new Error("the stand-in's log has an entry");
    const now = Date.now();
    const times = [3600_000, 86_400_000, 30 * 86_400_000].map((ms) => now - ms);
    library.log = times.map((at, i) => ({ ...entry, id: `t-${i}`, at }));
    const html = await (await get("/audit")).text();
    const [hour = 0, day = 0, month = 0] = times;
    expect(html).toContain(`title="${minute(hour)}">1 hour ago</time>`);
    expect(html).toContain(`title="${minute(day)}">1 day ago</time>`);
    expect(html).toContain(`>${minute(month)}</time>`);
  });
});
