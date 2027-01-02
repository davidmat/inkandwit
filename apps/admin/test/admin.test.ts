/**
 * The admin portal's Worker, offline, against a stand-in `AdminService` (decision 762): the door
 * (sign-in, the session cookie, sign-out), who is refused before and after it, what every answer
 * carries, and that each page asks the service for the right thing and shows what it answered.
 */

import { env } from "cloudflare:test";
import { ADMIN_API_METHODS } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { sessionCookie, stateCookie } from "../src/auth";
import { size } from "../src/format";
import { app } from "../src/index";
import { copyName } from "../src/reports";
import { SECURITY_HEADERS } from "../src/security";
import { duration } from "../src/statistics";
import { Library, T0 } from "./library";
import { demoGroups } from "./statistics-demo";

const ORIGIN = new URL(env.ADMIN_ORIGIN).origin;
const WEB = new URL(env.WEB_ORIGIN).origin;

let library: Library;
beforeEach(() => {
  library = new Library();
});

const envWith = (extra: Partial<Env> = {}) =>
  ({ ...env, LIBRARY: library, ...extra }) as unknown as Env;

const request = (path: string, init: RequestInit = {}, extra: Partial<Env> = {}) =>
  app.request(new URL(path, ORIGIN).href, { redirect: "manual", ...init }, envWith(extra));

const get = (path: string, cookie?: string, headers: Record<string, string> = {}) =>
  request(path, { headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } });

const post = (
  path: string,
  cookie: string | undefined,
  form: Record<string, string> = {},
  headers: Record<string, string> = { Origin: ORIGIN },
) =>
  request(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: new URLSearchParams(form).toString(),
  });

const cookieOf = (response: Response, name: string) =>
  response.headers
    .getSetCookie()
    .map((line) => new RegExp(`^${name}=([^;]*)`).exec(line)?.[1])
    .find((value) => value !== undefined);

/** Signs in through /sign-in and /auth and returns the session cookie. */
async function signIn(adminId = "owner"): Promise<string> {
  const start = await get("/sign-in");
  const state = new URL(start.headers.get("Location") ?? "").searchParams.get("state") ?? "";
  const back = await get(
    `/auth?ticket=${library.ticket(state, adminId)}&state=${state}`,
    `${stateCookie(env)}=${state}`,
  );
  expect(back.status).toBe(200);
  const token = cookieOf(back, sessionCookie(env));
  if (!token) throw new Error("no session");
  library.calls = [];
  return `${sessionCookie(env)}=${token}`;
}

const called = (name: string) => library.calls.filter((call) => call[0] === name);

describe("the door", () => {
  it("reports its commit", async () => {
    const health = await get("/health");
    expect(await health.json()).toEqual({
      ok: true,
      service: "admin",
      environment: env.ENVIRONMENT,
      commit: env.COMMIT,
    });
  });

  it("sends the browser to the API with a fresh state kept in a cookie", async () => {
    const start = await get("/sign-in");
    expect(start.status).toBe(302);
    const to = new URL(start.headers.get("Location") ?? "");
    expect(to.origin + to.pathname).toBe(new URL("/admin-sign-in", env.API_ORIGIN).href);
    const state = to.searchParams.get("state") ?? "";
    expect(state).toMatch(/^[A-Za-z0-9_-]{24,}$/);
    const set = start.headers.getSetCookie().join("\n");
    expect(set).toContain(`${stateCookie(env)}=${state}`);
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Lax/i);
    expect(set).toMatch(/Path=\//);
    const again = await get("/sign-in");
    expect(new URL(again.headers.get("Location") ?? "").searchParams.get("state")).not.toBe(state);
  });

  it("starts a session from a ticket made for this browser's state, once", async () => {
    const start = await get("/sign-in");
    const state = new URL(start.headers.get("Location") ?? "").searchParams.get("state") ?? "";
    const ticket = library.ticket(state);
    const back = await get(`/auth?ticket=${ticket}&state=${state}`, `${stateCookie(env)}=${state}`);
    expect(back.status).toBe(200);
    const html = await back.text();
    expect(html).toContain("Signed in as Owner");
    // A page that goes on by itself, so the next request starts from the portal's own page.
    expect(html).toContain('<meta http-equiv="refresh" content="0;url=/"');
    const set = back.headers.getSetCookie();
    const session = set.find((line) => line.startsWith(`${sessionCookie(env)}=`)) ?? "";
    expect(session).toMatch(/HttpOnly/i);
    expect(session).toMatch(/SameSite=Strict/i);
    expect(session).toMatch(/Path=\//);
    expect(Number(/Max-Age=(\d+)/.exec(session)?.[1])).toBeGreaterThan(12 * 3600 - 60);
    expect(Number(/Max-Age=(\d+)/.exec(session)?.[1])).toBeLessThanOrEqual(12 * 3600);
    expect(session).not.toMatch(/Domain=/i);
    // The state is spent with the ticket.
    expect(set.some((line) => line.startsWith(`${stateCookie(env)}=;`))).toBe(true);
    const twice = await get(
      `/auth?ticket=${ticket}&state=${state}`,
      `${stateCookie(env)}=${state}`,
    );
    expect(twice.status).toBe(403);
    expect(cookieOf(twice, sessionCookie(env))).toBeUndefined();
  });

  it("names its cookies so that no other host can set them, once deployed", async () => {
    const deployed = { ENVIRONMENT: "production" } as unknown as Partial<Env>;
    const start = await request("/sign-in", {}, deployed);
    const state = new URL(start.headers.get("Location") ?? "").searchParams.get("state") ?? "";
    expect(start.headers.getSetCookie().join("\n")).toMatch(
      new RegExp(`^__Host-admin_state=${state};.*Secure`, "i"),
    );
    const back = await request(
      `/auth?ticket=${library.ticket(state)}&state=${state}`,
      { headers: { Cookie: `__Host-admin_state=${state}` } },
      deployed,
    );
    const session = back.headers.getSetCookie().find((l) => l.startsWith("__Host-admin_session="));
    expect(session).toMatch(/Secure/i);
    expect(session).toMatch(/HttpOnly/i);
    expect(session).toMatch(/SameSite=Strict/i);
    expect(session).not.toMatch(/Domain=/i);
    // The cookie of local development opens nothing there.
    const token = /=([^;]+)/.exec(session ?? "")?.[1];
    expect(
      (await request("/", { headers: { Cookie: `admin_session=${token}` } }, deployed)).status,
    ).toBe(302);
    expect(
      (await request("/", { headers: { Cookie: `__Host-admin_session=${token}` } }, deployed))
        .status,
    ).toBe(200);
  });

  it("refuses a ticket that did not start in this browser, and leaves it unspent", async () => {
    const start = await get("/sign-in");
    const state = new URL(start.headers.get("Location") ?? "").searchParams.get("state") ?? "";
    const ticket = library.ticket(state);
    const tries = [
      get(`/auth?ticket=${ticket}&state=${state}`),
      get(
        `/auth?ticket=${ticket}&state=${state}`,
        `${stateCookie(env)}=another-state-entirely-000`,
      ),
      get(`/auth?ticket=${ticket}&state=`, `${stateCookie(env)}=`),
      get(`/auth?ticket=${ticket}`, `${stateCookie(env)}=${state}`),
    ];
    for (const response of await Promise.all(tries)) {
      expect(response.status).toBe(403);
      expect(cookieOf(response, sessionCookie(env))).toBeUndefined();
      expect(await response.text()).toContain("did not start here");
    }
    expect(library.tickets.has(ticket)).toBe(true);
    expect(library.sessions.size).toBe(0);
  });

  it("refuses a ticket the service does not take: wrong, or of an account that is no admin", async () => {
    const start = await get("/sign-in");
    const state = new URL(start.headers.get("Location") ?? "").searchParams.get("state") ?? "";
    const cookie = `${stateCookie(env)}=${state}`;
    expect((await get(`/auth?ticket=made-up&state=${state}`, cookie)).status).toBe(403);
    const member = library.ticket(state, "m2");
    const refused = await get(`/auth?ticket=${member}&state=${state}`, cookie);
    expect(refused.status).toBe(403);
    expect(cookieOf(refused, sessionCookie(env))).toBeUndefined();
  });

  it("signs out: the service ends the session and the cookie goes", async () => {
    const cookie = await signIn();
    const out = await post("/sign-out", cookie);
    expect(out.status).toBe(303);
    expect(out.headers.get("Location")).toBe("/signed-out");
    expect(out.headers.getSetCookie().some((l) => l.startsWith(`${sessionCookie(env)}=;`))).toBe(
      true,
    );
    expect(called("signOut").length).toBe(1);
    expect((await get("/", cookie)).status).toBe(302);
    expect(await (await get("/signed-out")).text()).toContain("Signed out");
  });
});

/** A path for each route, with something in place of each parameter. */
const pathOf = (pattern: string) =>
  pattern
    .replace(":workload", "summarise")
    .replace(":job", "bulletin")
    .replace(":change", "pause")
    .replace(":answer", "decline")
    .replace(
      ":id",
      pattern.startsWith("/members/")
        ? "m2"
        : pattern.startsWith("/requests/")
          ? "req-1"
          : pattern.startsWith("/reports/")
            ? "rep-2"
            : pattern.startsWith("/messages/")
              ? "msg-1"
              : pattern.startsWith("/data-requests/")
                ? "data-1"
                : pattern.startsWith("/feeds/")
                  ? "feed-1"
                  : "inv-open",
    );
const OPEN = new Set(["/health", "/sign-in", "/auth", "/signed-out"]);
const routes = () =>
  app.routes
    .filter((route) => route.path !== "*" && route.method !== "ALL")
    .map((route) => ({ method: route.method, path: route.path }));

describe("who gets in", () => {
  it("knows which routes are the door's", () => {
    const paths = routes().map((r) => `${r.method} ${r.path}`);
    expect(paths.filter((p) => OPEN.has(p.split(" ")[1] ?? "")).sort()).toEqual([
      "GET /auth",
      "GET /health",
      "GET /sign-in",
      "GET /signed-out",
    ]);
    expect(paths.length).toBeGreaterThan(15);
    // Only pages and form posts.
    expect(new Set(routes().map((r) => r.method))).toEqual(new Set(["GET", "POST"]));
  });

  it("sends every page to the door and refuses every change without a session", async () => {
    const member = "__Host-session=a-library-session-token-0123456789abcdef";
    const keys: (string | undefined)[] = [
      undefined,
      // The web app's session is not the portal's, whatever it is called here.
      member,
      `${sessionCookie(env)}=a-library-session-token-0123456789abcdef`,
      `${sessionCookie(env)}=`,
    ];
    for (const route of routes().filter((r) => !OPEN.has(r.path))) {
      for (const cookie of keys) {
        const response =
          route.method === "GET"
            ? await get(pathOf(route.path), cookie)
            : await post(pathOf(route.path), cookie, {
                note: "x",
                days: "7",
                model: "anthropic/haiku",
              });
        const what = `${route.method} ${route.path} with ${cookie ?? "no cookie"}`;
        if (route.method === "GET") {
          expect(response.status, what).toBe(302);
          // The Overview is where a sign-in ends by itself; any other page is named (#748).
          expect(response.headers.get("Location"), what).toBe(
            route.path === "/"
              ? "/sign-in"
              : `/sign-in?to=${encodeURIComponent(pathOf(route.path))}`,
          );
        } else {
          expect(response.status, what).toBe(401);
        }
        expect(await response.text(), what).not.toContain("Owner");
      }
    }
    expect(library.calls).toEqual([]);
  });

  it("sends only a person going to a page to sign in, never a picture, a font or a script", async () => {
    const page = { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" };
    const typed = await get("/members", undefined, { "Sec-Fetch-Site": "none", ...page });
    expect(typed.status).toBe(302);
    expect(typed.headers.get("Location")).toBe("/sign-in?to=%2Fmembers");
    // What a page of the portal's own may ask for besides pages. Sent to sign in, any of these
    // would walk the hand-off unseen and start a session, right after a sign-out too.
    const notPages = [
      { "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "image" },
      { "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "font" },
      { "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "style" },
      { "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty" },
      { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "iframe" },
    ];
    for (const headers of notPages) {
      const own = { "Sec-Fetch-Site": "same-origin", ...headers };
      for (const path of ["/members", "/favicon.ico", "/fonts/missing.woff2", "/sign-in"]) {
        const response = await get(path, undefined, own);
        expect(response.status, `${path} ${JSON.stringify(headers)}`).toBe(401);
        expect(response.headers.get("Location")).toBeNull();
        expect(cookieOf(response, stateCookie(env))).toBeUndefined();
      }
      // The way back is a page too: a ticket is not spent by anything else.
      const ticket = library.ticket("state-1");
      const back = await get(
        `/auth?ticket=${ticket}&state=state-1`,
        `${stateCookie(env)}=state-1`,
        own,
      );
      expect(back.status).toBe(403);
      expect(cookieOf(back, sessionCookie(env))).toBeUndefined();
      expect(library.tickets.has(ticket)).toBe(true);
    }
    expect(library.sessions.size).toBe(0);
    // A client that says nothing about itself is no browser, and has no cookie to gain.
    expect((await get("/members")).status).toBe(302);
  });

  it("opens every page for a signed-in admin", async () => {
    const cookie = await signIn();
    for (const route of routes().filter((r) => r.method === "GET" && !OPEN.has(r.path))) {
      const response = await get(pathOf(route.path), cookie);
      expect(response.status, route.path).toBe(200);
      expect(await response.text(), route.path).toContain("Signed in as");
    }
  });

  it("ends the session the moment the account is no longer an admin", async () => {
    const cookie = await signIn();
    expect((await get("/members", cookie)).status).toBe(200);
    library.admins.delete("owner");
    const page = await get("/members", cookie);
    expect(page.status).toBe(302);
    expect(page.headers.get("Location")).toBe("/sign-in?to=%2Fmembers");
    expect(page.headers.getSetCookie().some((l) => l.startsWith(`${sessionCookie(env)}=;`))).toBe(
      true,
    );
    const change = await post("/invites", cookie, { email: "late@example.test" });
    expect(change.status).toBe(401);
    expect(called("createInvite")).toEqual([]);
  });

  it("sends the admin to the door when the service refuses in the middle of a request", async () => {
    const cookie = await signIn();
    // The session check passes, then the role goes before the page's own call.
    const token = cookie.split("=")[1] ?? "";
    const real = library.session.bind(library);
    library.session = async (t: string) => {
      const admin = await real(t);
      library.sessions.delete(token);
      return admin;
    };
    const page = await get("/members", cookie);
    expect(page.status).toBe(302);
    expect(page.headers.get("Location")).toBe("/sign-in?to=%2Fmembers");
  });
});

describe("where a request comes from", () => {
  it("takes a change only from the portal's own pages", async () => {
    const cookie = await signIn();
    const form = { email: "elsewhere@example.test", note: "from elsewhere" };
    const refused: Record<string, string>[] = [
      // The web app shares the portal's site, so the browser sends the cookie: the origin decides.
      { Origin: WEB },
      { Origin: WEB, "Sec-Fetch-Site": "same-site" },
      { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
      { Origin: "null" },
      {},
      // Whatever Origin says, the browser's own account of the request must agree.
      { Origin: ORIGIN, "Sec-Fetch-Site": "same-site" },
      { Origin: ORIGIN, "Sec-Fetch-Site": "cross-site" },
      { Origin: `${ORIGIN}.evil.example` },
    ];
    for (const headers of refused) {
      const response = await post("/invites", cookie, form, headers);
      expect(response.status, JSON.stringify(headers)).toBe(403);
      expect(await response.text()).toBe("Cross-site request refused.");
    }
    expect(library.calls).toEqual([]);
    const own = await post("/invites", cookie, form, {
      Origin: ORIGIN,
      "Sec-Fetch-Site": "same-origin",
    });
    expect(own.status).toBe(200);
    expect(called("createInvite").length).toBe(1);
  });

  it("lets another site only navigate to a page, never fetch, frame or embed one", async () => {
    const cookie = await signIn();
    const navigate = { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" };
    for (const site of ["same-site", "cross-site"]) {
      const link = await get("/members", cookie, { "Sec-Fetch-Site": site, ...navigate });
      expect(link.status, site).toBe(200);
      const refused = [
        { "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty" },
        { "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "image" },
        { "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "script" },
        { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "iframe" },
        { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "embed" },
        {},
      ];
      for (const headers of refused) {
        const response = await get("/members", cookie, { "Sec-Fetch-Site": site, ...headers });
        expect(response.status, `${site} ${JSON.stringify(headers)}`).toBe(403);
        expect(await response.text()).not.toContain("Owner");
      }
    }
    expect((await get("/members", cookie, { "Sec-Fetch-Site": "same-origin" })).status).toBe(200);
    expect((await get("/members", cookie, { "Sec-Fetch-Site": "none", ...navigate })).status).toBe(
      200,
    );
  });

  it("takes no method but GET and POST", async () => {
    const cookie = await signIn();
    for (const method of ["PUT", "DELETE", "PATCH", "OPTIONS"]) {
      const response = await request("/invites", {
        method,
        headers: { Cookie: cookie, Origin: ORIGIN },
      });
      expect(response.status, method).toBe(405);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    }
    expect(library.calls).toEqual([]);
  });
});

describe("what every answer carries", () => {
  it("has the headers on pages, redirects, refusals and errors alike", async () => {
    const cookie = await signIn();
    library.failing = "members";
    const answers: Record<string, Response> = {
      page: await get("/", cookie),
      door: await get("/sign-in"),
      "signed out": await get("/signed-out"),
      "not signed in": await get("/models"),
      refused: await post("/invites", cookie, {}, { Origin: WEB }),
      "not found": await get("/no-such-page", cookie),
      "no such method": await request("/", { method: "DELETE" }),
      broken: await get("/members", cookie),
      health: await get("/health"),
    };
    expect(answers.broken?.status).toBe(500);
    expect(await answers.broken?.text()).toContain("<h1>Something went wrong</h1>");
    expect(answers["not found"]?.status).toBe(404);
    for (const [what, response] of Object.entries(answers))
      for (const [name, value] of Object.entries(SECURITY_HEADERS))
        expect(response.headers.get(name), `${name} on ${what}`).toBe(value);
    const policy = SECURITY_HEADERS["Content-Security-Policy"] ?? "";
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("form-action 'self'");
    expect(policy).not.toMatch(/script-src|unsafe|\*|https?:/);
    expect(SECURITY_HEADERS["Cache-Control"]).toBe("no-store");
    // Not "no-referrer": a browser then posts the portal's own forms with `Origin: null`, which
    // the door refuses (test/node/browser.test.ts shows it in Chromium).
    expect(SECURITY_HEADERS["Referrer-Policy"]).toBe("same-origin");
  });

  it("runs no script and styles nothing inline, as its policy says", async () => {
    const cookie = await signIn();
    library.settings.reembed = {
      model: "@cf/embed",
      done: 3,
      total: 9,
      running: true,
      startedAt: Date.now(),
      finishedAt: null,
    };
    const pages = [
      "/",
      "/members",
      "/invites",
      "/fair-use",
      "/statistics",
      "/statistics?days=90",
      "/models",
      "/integrations",
      "/app-health",
      "/feeds",
      // A feed's name, its page's address and its entries, each with markup in it.
      "/feeds/feed-2",
      "/messages",
      "/reports",
      // A member's words, a page's address and its text, each with markup in it.
      "/reports/rep-1",
      "/reports/rep-2",
      "/data-requests",
      "/jobs",
      "/jobs/periodicals",
      "/stores",
      "/app-review",
      "/sign-up",
      "/iphone-app",
      "/audit",
      "/signed-out",
    ];
    for (const path of pages) {
      const html = await (await get(path, cookie)).text();
      expect(html, path).not.toMatch(/<script/i);
      expect(html, path).not.toMatch(/\sstyle=/i);
      expect(html, path).not.toMatch(/\son[a-z]+=/i);
      expect(html, path).not.toMatch(/javascript:/i);
      expect(html, path).toContain('<link rel="stylesheet" href="/admin.css"');
      expect(html, path).toContain('<html lang="en">');
    }
  });

  it("shows a name as text, whatever is in it", async () => {
    const cookie = await signIn();
    const html = await (await get("/members", cookie)).text();
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert");
  });

  it("is bound to nothing but the service and its own stylesheet", () => {
    const allowed = new Set([
      "ENVIRONMENT",
      "COMMIT",
      "ADMIN_ORIGIN",
      "API_ORIGIN",
      "WEB_ORIGIN",
      "BENCH_ORIGIN",
      "LIBRARY",
      "ASSETS",
    ]);
    // The test runner adds bindings of its own, which the deployed Worker does not have.
    const own = Object.keys(env).filter((key) => !key.startsWith("__VITEST_POOL_WORKERS_"));
    expect(own.filter((key) => !allowed.has(key))).toEqual([]);
    expect(own).toContain("LIBRARY");
  });
});

describe("the pages", () => {
  it("shows the overview's counts and the latest of the audit log", async () => {
    const cookie = await signIn();
    const html = await (await get("/", cookie)).text();
    expect(html).toContain("<b>2</b>members, 1 of them an admin");
    expect(html).toContain("<b>1</b>invite still open");
    expect(html).toContain("Chose a model");
    expect(html).toContain('aria-current="page">Overview</a>');
    expect(html).toContain("2026-12-19 09:30 UTC");
  });

  it("lists members as accounts", async () => {
    const cookie = await signIn();
    const html = await (await get("/members", cookie)).text();
    expect(html).toContain('<span class="chip">Admin</span>');
    expect(html).toContain("No session now");
    expect(called("members").length).toBe(1);
  });

  it("pages through the members when one answer does not hold them all (#422)", async () => {
    const cookie = await signIn();
    const whole = await (await get("/members", cookie)).text();
    expect(whole).not.toContain("The next accounts");
    expect(whole).not.toContain('name="from"');
    library.membersPage = 1;
    const first = await (await get("/members", cookie)).text();
    expect(first).toContain("2 accounts, 1 to 1 here.");
    expect(first).toContain('<a href="/members?from=1">The next accounts</a>');
    expect(first).not.toContain('action="/members/m2/pause"');
    const second = await (await get("/members?from=1", cookie)).text();
    expect(second).toContain("2 accounts, 2 to 2 here.");
    expect(second).toContain('<a href="/members">The first accounts</a>');
    expect(second).toContain('href="/members/m2/remove?from=1"');
    // A change on a later page comes back to that page, taken or refused.
    expect(second).toMatch(/action="\/members\/m2\/pause"[\s\S]*?name="from" value="1"/);
    const paused = await post("/members/m2/pause", cookie, { from: "1" });
    expect(paused.status).toBe(303);
    expect(paused.headers.get("Location")).toBe("/members?from=1&done=paused#member-m2");
    const again = await post("/members/m2/pause", cookie, { from: "1" });
    expect(again.status).toBe(409);
    expect(await again.text()).toContain("2 accounts, 2 to 2 here.");
    const invites = await post("/members/m2/invites", cookie, { left: "2", from: "1" });
    expect(invites.headers.get("Location")).toBe("/members?from=1&done=invitations-set#member-m2");
    // Ways to sign in sit on every page, and come back to the one they were set on.
    expect(second).toMatch(
      /action="\/ways\/google" id="ways">\s*<input type="hidden" name="from" value="1"/,
    );
    const google = await post("/ways/google", cookie, { on: "1", from: "1" });
    expect(google.headers.get("Location")).toBe("/members?from=1&done=google-on#ways");
    // The removal's own page finds the account on the page it was linked from.
    const remove = await (await get("/members/m2/remove?from=1", cookie)).text();
    expect(remove).toContain("Remove ");
    expect(remove).toContain('href="/members?from=1"');
    expect(await (await get("/members?from=7", cookie)).text()).toContain(
      "No account from here on: there are 2.",
    );
  });

  it("shows who signs in with Google, and turns it on and off where there is a client", async () => {
    const cookie = await signIn();
    // Whether a Google account opens an account, never which one: the stand-in's second member.
    let html = await (await get("/members", cookie)).text();
    expect(html.match(/<td data-label="Signs in with">1 passkey, Google<\/td>/g)).toHaveLength(1);
    expect(html).not.toContain("gmail");
    // Off until the admin turns it on.
    expect(html).toContain("<strong>Google: off.</strong>");
    expect(html).toContain('name="on" value="1"');
    const on = await post("/ways/google", cookie, { on: "1" });
    expect(on.status).toBe(303);
    expect(on.headers.get("Location")).toBe("/members?done=google-on#ways");
    expect(called("setGoogle")).toEqual([["setGoogle", true]]);
    html = await (await get("/members", cookie)).text();
    expect(html).toContain("<strong>Google: on.</strong>");
    expect(html).toContain('name="on" value="0"');
    await post("/ways/google", cookie, { on: "0" });
    expect(called("setGoogle").at(-1)).toEqual(["setGoogle", false]);
    // A post without the form's own value changes nothing.
    await post("/ways/google", cookie, {});
    await post("/ways/google", cookie, { on: "true" });
    expect(called("setGoogle").length).toBe(2);

    // Without a Google client there is nothing to turn on, and a post that tries is told why.
    library.google = "unset";
    html = await (await get("/members", cookie)).text();
    expect(html).toContain("<strong>Google: not set up.</strong>");
    expect(html).not.toContain('name="on"');
    const refused = await post("/ways/google", cookie, { on: "1" });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain("This environment has no Google client yet.");
  });

  it("shows each outside service with its switch, state and figures, and turns it on and off", async () => {
    const cookie = await signIn();
    let html = await (await get("/integrations", cookie)).text();
    expect(called("integrations")).toEqual([["integrations"]]);
    expect(html).toContain('<a href="/integrations" aria-current="page">Integrations</a>');
    // Every service of the registry, each with its switch.
    for (const [id, name] of [
      ["x", "X"],
      ["websearch", "Web search"],
      ["rendering", "Page rendering"],
      ["transcripts", "Transcripts"],
    ]) {
      expect(html).toContain(`<section class="card workload" id="${id}"`);
      expect(html).toContain(`action="/integrations/${id}"`);
      expect(html).toContain(`<h2 id="${id}-name">${name} `);
    }
    // One answering, with the day's posts against its limit and its calls with their mean time.
    expect(html).toContain('<h2 id="x-name">X <span class="chip ok">On</span></h2>');
    expect(html).toContain("Posts read today: 31 of 2,000");
    expect(html).toContain("The last call succeeded, <time");
    expect(html).toContain(": the service said too much was asked of it.");
    const calls = (label: string, ...cells: string[]) =>
      `<th scope="row">${label}</th>${cells.map((cell) => `<td class="num">${cell}</td>`).join("")}`;
    expect(html).toContain(calls("Today", "14", "0", "430 ms"));
    expect(html).toContain(calls("Last 7 days", "96", "1", "415 ms"));
    // One failing: since when, and the kind of the failure, never its words.
    expect(html).toMatch(
      /<span class="chip failed">Failing<\/span> Every call has failed, the first <time[^>]*>[^<]*<\/time>: the service refused the app(&#39;|')s key\./,
    );
    // One never called, and one switched off, which offers to turn it on.
    expect(html).toContain("No call has been made yet.");
    expect(html).toContain(calls("Today", "0", "0", "–"));
    expect(html).toContain('<h2 id="transcripts-name">Transcripts <span class="chip">Off</span>');
    expect(html).toMatch(
      /action="\/integrations\/transcripts"[\s\S]*?name="on" value="1"[\s\S]*?Turn Transcripts on/,
    );
    expect(html).toMatch(/action="\/integrations\/x"[\s\S]*?name="on" value="0"[\s\S]*?Turn X off/);

    const off = await post("/integrations/x", cookie, { on: "0" });
    expect(off.status).toBe(303);
    expect(off.headers.get("Location")).toBe("/integrations?done=service-off#x");
    expect(called("setIntegration")).toEqual([["setIntegration", "x", false]]);
    html = await (await get("/integrations", cookie)).text();
    expect(html).toContain('<h2 id="x-name">X <span class="chip">Off</span></h2>');
    await post("/integrations/x", cookie, { on: "1" });
    expect(called("setIntegration").at(-1)).toEqual(["setIntegration", "x", true]);
    // A post without the form's own value changes nothing.
    await post("/integrations/x", cookie, {});
    await post("/integrations/x", cookie, { on: "true" });
    expect(called("setIntegration").length).toBe(2);
    // A service that is not in the registry has no switch.
    const unknown = await post("/integrations/feeds", cookie, { on: "0" });
    expect(unknown.status).toBe(404);
    expect(await unknown.text()).toContain("no such service");

    // Where the environment lacks what a service needs, the page says what is missing.
    const x = library.services[0];
    if (x) x.ready = false;
    html = await (await get("/integrations", cookie)).text();
    expect(html).toContain('<h2 id="x-name">X <span class="chip">Not set up</span></h2>');
    expect(html).toContain("This environment has no X API token.");
  });

  it("shows errors, backups and restore tests, and what is wrong now", async () => {
    const cookie = await signIn();
    let html = await (await get("/app-health", cookie)).text();
    expect(called("health")).toEqual([["health"]]);
    expect(html).toContain('<a href="/app-health" aria-current="page">Health<span class="count">');
    // The rest is Cloudflare's to show (decision 1270).
    expect(html).toContain("https://dash.cloudflare.com/?to=/:account/workers/services/view/");
    expect(html).toMatch(/does not get its turn: <a href="\/jobs">[A-Z][^<]+<\/a>/);
    expect(html).toContain("no good backup of the last 36 hours");
    expect(html).toContain("GET /items/:value");
    expect(html).toContain("1,204");
    expect(html).toContain("Restore test");
    expect(html).toContain("&lt;b&gt;items&lt;/b&gt;");
    expect(html).toContain("2 lost");
    // What waits for the admin says where it is answered.
    library.keeper = {
      ...library.keeper,
      troubles: [{ what: "data-request" }, { what: "shared-page" }, { what: "invite-request" }],
    };
    const waits = await (await get("/app-health", cookie)).text();
    for (const [href, page] of [
      ["/data-requests", "Data requests"],
      ["/reports", "Reports"],
      ["/requests", "Requests"],
    ])
      expect(waits).toContain(`: <a href="${href}">${page}</a>.`);
    const fault = { worker: "api", frame: "", count: 6, today: 6, firstAt: 1, lastAt: 2 };
    library.keeper = {
      troubles: [{ what: "runs" }],
      faults: [
        { ...fault, place: "run chat", kind: "model_error" },
        { ...fault, place: "run diary", kind: "odd" },
      ],
      backups: [],
      restores: [],
    };
    html = await (await get("/app-health", cookie)).text();
    expect(html).toContain("At least five runs of the Librarian or the Publicist failed");
    expect(html).toMatch(/run chat: [A-Z]/);
    expect(html).toContain("The model gave an error");
    expect(html).toContain("run diary<");
    library.keeper = { troubles: [], faults: [], backups: [], restores: [] };
    html = await (await get("/app-health", cookie)).text();
    expect(html).toContain("All is well");
    expect(html).toContain("None has been made yet.");
    // Work the queue gave up on, by kind, with what the admin can do about it.
    expect(html).toContain("Writing a summary");
    const drop = await post("/letters/check/drop", cookie, { sure: "1" });
    expect(drop.status).toBe(303);
    expect(drop.headers.get("Location")).toBe("/app-health?done=letters-deleted&n=3#letters");
    expect((await post("/letters/enrich/resend", cookie, {})).status).toBe(303);
    expect(called("dropLetters")).toEqual([["dropLetters", "check"]]);
    expect(called("resendLetters")).toEqual([["resendLetters", "enrich"]]);
    expect(library.letterList).toEqual([]);
    const gone = await post("/letters/enrich/resend", cookie, {});
    expect(gone.status).toBe(404);
    expect(await gone.text()).toContain("no messages of that kind any more");
    // When the keeper itself is what is wrong, the page still opens and says so.
    library.keeper = { error: "The keeper does not answer.", kind: "away" };
    const away = await get("/app-health", cookie);
    expect(away.status).toBe(503);
    expect(await away.text()).toContain("The keeper does not answer.");
  });

  it("lists the feeds made from pages, and what is wrong with one", async () => {
    const cookie = await signIn();
    const html = await (await get("/feeds", cookie)).text();
    expect(called("feeds")).toEqual([["feeds"]]);
    expect(html).toContain('<a href="/feeds" aria-current="page">Feeds</a>');
    expect(html).toContain('<a href="/feeds/feed-1">Engineering notes</a>');
    expect(html).toContain("notes.example");
    expect(html).toContain('<span class="chip ok">Working</span>');
    expect(html).toContain('<span class="chip failed">Failing</span>');
    expect(html).toContain("the recipe finds nothing on the page, which may have changed");
    expect(html).toContain("Has a feed of its own now");
    library.feedList = [];
    expect(await (await get("/feeds", cookie)).text()).toContain("No feed has been made yet.");
  });

  it("shows what shared work holds and removes a page's work by its address", async () => {
    const cookie = await signIn();
    const html = await (await get("/shared-work", cookie)).text();
    expect(html).toContain('<a href="/shared-work" aria-current="page">Shared work</a>');
    expect(html).toContain("The text read from a page");
    expect(html).toContain("1.3 MB");

    const gone = await post("/shared-work", cookie, {
      address: "https://example.com/a-page",
      removed: "1",
      sure: "1",
    });
    expect(gone.status).toBe(200);
    const said = await gone.text();
    expect(said).toContain("2 pieces of work were removed.");
    // The address is in the call and nowhere on the page that answers.
    expect(said).not.toContain("example.com/a-page");
    expect(called("setSharedRemoved")).toEqual([
      ["setSharedRemoved", "https://example.com/a-page", true],
    ]);
    const back = await post("/shared-work", cookie, {
      address: "https://example.com/a-page",
      removed: "0",
    });
    expect(await back.text()).toContain("shared again from now on");

    const never = await post("/shared-work", cookie, {
      address: "https://example.com/search?q=a",
      removed: "1",
      sure: "1",
    });
    expect(never.status).toBe(400);
    expect(await never.text()).toContain("Nothing is ever kept for this address.");
    // A form that says neither changes nothing.
    expect((await post("/shared-work", cookie, { address: "https://example.com/b" })).status).toBe(
      303,
    );
    expect(called("setSharedRemoved")).toHaveLength(3);

    const repeated = await post("/shared-work/repeat", cookie, {});
    expect(repeated.status).toBe(303);
    const told = repeated.headers.get("location") ?? "";
    expect(told).toBe("/shared-work?done=removals-repeated&n=3");
    expect(await (await get(told, cookie)).text()).toContain(
      "3 removed addresses were told to shared work again.",
    );
    expect(called("repeatSharedRemovals")).toHaveLength(1);

    library.shared = null;
    expect(await (await get("/shared-work", cookie)).text()).toContain(
      "Shared work does not answer.",
    );
    const unheard = await post("/shared-work/repeat", cookie, {});
    expect(unheard.status).toBe(503);
    expect(await unheard.text()).toContain("Shared work does not answer. Try again later.");
  });

  it("shows a feed with its recipe, and what a page says stays text", async () => {
    const cookie = await signIn();
    let html = await (await get("/feeds/feed-1", cookie)).text();
    expect(html).toMatch(/name="entry" value="article\.post"/);
    expect(html).toMatch(/name="link" value="h2 a"/);
    expect(html).toMatch(/name="title-selector" value=""/);
    expect(html).toContain("How we moved a queue");
    const [, odd] = library.feedList;
    if (!odd) throw new Error("no feed");
    odd.ownFeed = "javascript:alert(2)";
    html = await (await get("/feeds/feed-2", cookie)).text();
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('<span class="address">javascript:alert(2)</span>');
    const gone = await get("/feeds/no-such-feed", cookie);
    expect(gone.status).toBe(404);
    expect(await gone.text()).toContain("There is no such feed, or no longer.");
  });

  it("tries a recipe before it is saved, and saves what was tried", async () => {
    const cookie = await signIn();
    const form = {
      title: "Notes",
      entry: " li.post ",
      link: "a",
      "title-selector": "h3",
      date: "",
      summary: "",
    };
    const recipe = { entry: "li.post", link: "a", title: "h3", date: null, summary: null };
    const tried = await post("/feeds/feed-1/preview", cookie, form);
    expect(tried.status).toBe(200);
    expect(called("previewFeed")).toEqual([["previewFeed", "feed-1", recipe]]);
    expect(called("changeFeed")).toEqual([]);
    let html = await tried.text();
    expect(html).toContain("1 entry on the page as it is now. The recipe is not saved yet.");
    expect(html).toContain("Found &lt;b&gt;now&lt;/b&gt;");
    // The form holds what was tried, so Save keeps it.
    expect(html).toMatch(/name="entry" value="li\.post"/);
    expect(html).toMatch(/name="title" value="Notes"/);
    library.preview = { problem: "refused" };
    html = await (await post("/feeds/feed-1/preview", cookie, form)).text();
    expect(html).toContain("Nothing: the site refused to show the page.");

    const saved = await post("/feeds/feed-1", cookie, form);
    expect(saved.status).toBe(303);
    expect(saved.headers.get("Location")).toBe("/feeds/feed-1?done=feed-saved");
    expect(called("changeFeed")).toEqual([["changeFeed", "feed-1", { title: "Notes", recipe }]]);
    // One that cannot be saved says so, and loses nothing that was typed.
    const refused = await post("/feeds/feed-1", cookie, { ...form, entry: "", date: "time.at" });
    expect(refused.status).toBe(400);
    html = await refused.text();
    expect(html).toContain("A recipe needs an entry.");
    expect(html).toMatch(/name="date" value="time\.at"/);
  });

  it("has a model write a recipe again, and saves nothing by itself", async () => {
    const cookie = await signIn();
    const html = await (await post("/feeds/feed-1/repair", cookie)).text();
    expect(called("repairFeed")).toEqual([["repairFeed", "feed-1"]]);
    expect(html).toContain("What the model&#39;s recipe finds");
    expect(html).toMatch(/name="entry" value="div\.repaired"/);
    expect(called("changeFeed")).toEqual([]);
  });

  it("reads, pauses and deletes a feed, a deletion only when it was ticked", async () => {
    const cookie = await signIn();
    expect((await post("/feeds/feed-1/run", cookie)).status).toBe(303);
    expect(called("runFeed")).toEqual([["runFeed", "feed-1"]]);
    await post("/feeds/feed-1/pause", cookie, { paused: "1" });
    expect(await (await get("/feeds/feed-1", cookie)).text()).toMatch(
      /name="paused" value="0"[\s\S]*?Resume/,
    );
    await post("/feeds/feed-1/pause", cookie, { paused: "0" });
    await post("/feeds/feed-1/pause", cookie, { paused: "yes" });
    expect(called("setFeedPaused")).toEqual([
      ["setFeedPaused", "feed-1", true],
      ["setFeedPaused", "feed-1", false],
    ]);
    await post("/feeds/feed-1/delete", cookie);
    expect(called("removeFeed")).toEqual([]);
    const removed = await post("/feeds/feed-1/delete", cookie, { sure: "1" });
    expect(removed.headers.get("Location")).toBe("/feeds?done=feed-deleted");
    expect(called("removeFeed")).toEqual([["removeFeed", "feed-1"]]);
    expect((await post("/feeds/feed-1/run", cookie)).status).toBe(404);
  });

  it("lists the pages members shared, and counts them on the overview", async () => {
    const cookie = await signIn();
    expect(await (await get("/", cookie)).text()).toContain(
      '<b>2</b>pages are shared by their members, to have a problem looked at<a href="/reports">Reports</a>',
    );
    const html = await (await get("/reports", cookie)).text();
    expect(called("reports")).toEqual([["reports"]]);
    // Listing opens none of them: nothing is recorded as read.
    expect(called("report")).toEqual([]);
    expect(html).toContain('<a href="/reports" aria-current="page">Reports<span class="count">');
    expect(html).toContain("the one thing of a library this portal shows");
    // A page with no title is known by its address; its member's words are text.
    expect(html).toContain(
      '<a href="/reports/rep-1">https://paywalled.example/2026/the-end-of-search?ref=&lt;b&gt;</a>',
    );
    expect(html).toContain("It never opens. &lt;img src=x&gt; &quot;Why?&quot;");
    expect(html).toContain('<span class="chip failed">Could not be read</span>');
    expect(html).toContain('<span class="muted">Not yet</span>');
    expect(html).toContain('<a href="/reports/rep-2">On saving things</a>');
    expect(html).toContain('<span class="muted">Nothing said</span>');
    expect(html).toContain('<span class="chip ok">Read</span>');
    expect(html).not.toContain("Only the newest");

    library.reportList = [];
    expect(await (await get("/reports", cookie)).text()).toContain("No page is shared now.");
    expect(await (await get("/", cookie)).text()).not.toContain("to have a problem looked at<a");
  });

  it("shows one shared page with what went wrong on it, as text", async () => {
    const cookie = await signIn();
    let html = await (await get("/reports/rep-1", cookie)).text();
    expect(called("report")).toEqual([["report", "rep-1"]]);
    expect(html).toContain("Opening this page was written to the audit log.");
    expect(html).toContain(
      '<p class="shared-note">It never opens. &lt;img src=x&gt; &quot;Why?&quot;\nA second line.</p>',
    );
    expect(html).toContain(
      '<a class="address" href="https://paywalled.example/2026/the-end-of-search?ref=&lt;b&gt;" rel="noopener noreferrer">',
    );
    expect(html).toContain(
      '<dd class="error">The page answered 403 and the extension sent no copy.</dd>',
    );
    expect(html).toMatch(
      /<th scope="row">Snapshot<\/th><td><span class="chip failed">Failed<\/span><\/td><td class="num">3<\/td><td class="change">fetch https:\/\/paywalled\.example\/2026\/the-end-of-search failed: 403<\/td>/,
    );
    expect(html).toContain("No copy of this page was kept.");
    expect(html).toContain("No text was read from this page.");
    // Nothing to download, so nothing offers it.
    expect(html).not.toContain("/copy");

    html = await (await get("/reports/rep-2", cookie)).text();
    expect(html).toContain("<title>On saving things · Admin portal · Ink &amp; Wit</title>");
    expect(html).toContain("Nothing: the page was shared without a note.");
    expect(html).toMatch(
      /Saved <time[^>]*>[^<]*<\/time> by the member(&#39;|')s browser, as they saw the page: text\/html, 48\.2 kB\./,
    );
    expect(html).toContain('<form method="post" action="/reports/rep-2/copy">');
    expect(html).toContain("Read by defuddle 0.6.4, which scored it 0.82.");
    // The page's text with its line breaks, and its markup as text.
    expect(html).toContain(
      "<pre>On saving things\n\nParagraph 1 of an article. &lt;script&gt;alert(2)&lt;/script&gt;\n  Indented line.</pre>",
    );
    expect(html).toContain("Only the first 20,000 characters are shown.");
    for (const [stage, ended] of [
      ["Snapshot", '<span class="chip ok">Done</span>'],
      ["Extraction", '<span class="chip ok">Done</span>'],
      ["Summary and Topics", '<span class="chip">Waiting</span>'],
    ])
      expect(html).toContain(`<th scope="row">${stage}</th><td>${ended}</td>`);

    // A share that is over, or was never one: said so, and nothing of a page.
    const gone = await get("/reports/no-such-share", cookie);
    expect(gone.status).toBe(404);
    const said = await gone.text();
    expect(said).toContain("This page is not shared, or no longer.");
    expect(said).toContain('<a class="alone" href="/reports">The pages that are shared now</a>');
  });

  it("links only a web address, whatever an item's address holds", async () => {
    const cookie = await signIn();
    const [first, second] = library.reportList;
    if (!first || !second) throw new Error("no reports");
    first.url = "javascript:alert(1)";
    second.url = "upload:9f2c.pdf";
    let html = await (await get("/reports/rep-1", cookie)).text();
    expect(html).toContain('<span class="address">javascript:alert(1)</span>');
    expect(html).not.toContain('href="javascript:');
    html = await (await get("/reports/rep-2", cookie)).text();
    expect(html).toContain("<dd>A file the member uploaded</dd>");
    expect(html).not.toContain('href="upload:');
  });

  it("hands out the saved copy as a file, asked for by the portal's own form", async () => {
    const cookie = await signIn();
    const file = await post("/reports/rep-2/copy", cookie);
    expect(file.status).toBe(200);
    expect(called("reportCopy")).toEqual([["reportCopy", "rep-2"]]);
    // A file to keep, never a page to draw: no type a browser would show, and no guessing.
    expect(file.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(file.headers.get("Content-Disposition")).toBe(
      'attachment; filename="shared-page-rep-2.html"',
    );
    expect(file.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(file.headers.get("Content-Security-Policy")).toBe(
      SECURITY_HEADERS["Content-Security-Policy"],
    );
    expect(file.headers.get("Cache-Control")).toBe("no-store");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(library.copyBytes);

    // Not by a link, and not from another site's page: the download and its record start here.
    expect((await get("/reports/rep-2/copy", cookie)).status).toBe(404);
    expect((await post("/reports/rep-2/copy", cookie, {}, { Origin: WEB })).status).toBe(403);
    expect(called("reportCopy").length).toBe(1);

    // A page with no copy, and a share that is over.
    const none = await post("/reports/rep-1/copy", cookie);
    expect(none.status).toBe(404);
    expect(await none.text()).toContain("No copy of this page was kept.");
    const gone = await post("/reports/no-such-share/copy", cookie);
    expect(gone.status).toBe(404);
    expect(await gone.text()).toContain("This page is not shared, or no longer.");
  });

  it("names the file by the share and the copy's kind, and by nothing of the page", () => {
    expect(copyName("rep-2", "text/html; charset=utf-8")).toBe("shared-page-rep-2.html");
    expect(copyName("01JABC", "application/pdf")).toBe("shared-page-01JABC.pdf");
    expect(copyName("01JABC", "application/epub+zip")).toBe("shared-page-01JABC.epub");
    expect(copyName("01JABC", "image/svg+xml")).toBe("shared-page-01JABC.bin");
    // An id is the service's own, but the header it goes into is kept whole whatever it is.
    expect(copyName('a"b/../c\r\nX: y', "text/plain")).toBe("shared-page-abcXy.txt");
  });

  it("pauses and resumes a member, and never offers that for an admin", async () => {
    const cookie = await signIn();
    const html = await (await get("/members", cookie)).text();
    expect(html).toContain('action="/members/m2/pause"');
    expect(html).toContain('href="/members/m2/remove"');
    // An admin's account has its invitations to set, and no form that pauses or removes it.
    expect(html).not.toMatch(/(action|href)="\/members\/owner\/(pause|resume|remove|restore)"/);
    expect(html).not.toContain('href="/members/owner/');
    expect(html).toContain("An admin&#39;s account stays open");

    const paused = await post("/members/m2/pause", cookie);
    expect(paused.status).toBe(303);
    expect(paused.headers.get("Location")).toBe("/members?done=paused#member-m2");
    expect(called("changeMember")).toEqual([["changeMember", "pause", "m2"]]);
    const after = await (await get("/members", cookie)).text();
    expect(after).toContain('<span class="chip">Paused</span>');
    expect(after).toContain('action="/members/m2/resume"');
    expect(after).not.toContain('action="/members/m2/pause"');
    expect(await (await get("/", cookie)).text()).toContain("1 of them an admin, 1 paused");

    // A second press, from a page that is out of date, changes nothing and says so.
    const again = await post("/members/m2/pause", cookie);
    expect(again.status).toBe(409);
    expect(await again.text()).toContain("cannot be changed that way now");
    expect((await post("/members/m2/resume", cookie)).status).toBe(303);
    expect(await (await get("/members", cookie)).text()).toContain('action="/members/m2/pause"');

    // The service refuses an admin's account whatever the page offered.
    const owner = await post("/members/owner/pause", cookie);
    expect(owner.status).toBe(409);
    expect(await owner.text()).toContain("An admin&#39;s account cannot be paused or removed.");
    expect((await post("/members/nobody/pause", cookie)).status).toBe(404);
    expect((await post("/members/m2/delete", cookie)).status).toBe(404);
  });

  it("removes a member only after a page that says what it does, and reopens the account", async () => {
    const cookie = await signIn();
    // The link on the members page changes nothing: it opens the step before.
    const ask = await get("/members/m2/remove", cookie);
    expect(ask.status).toBe(200);
    const asked = await ask.text();
    const day = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    expect(asked).toContain("closes now and is deleted for good in 30 days");
    expect(asked).toContain(`>${day}</time>`);
    expect(asked).toContain('<form method="post" action="/members/m2/remove">');
    expect(asked).toContain('href="/members">Keep the account</a>');
    expect(called("changeMember")).toEqual([]);
    expect((await get("/members/owner/remove", cookie)).status).toBe(404);
    expect((await get("/members/nobody/remove", cookie)).status).toBe(404);

    const removed = await post("/members/m2/remove", cookie);
    expect(removed.status).toBe(303);
    expect(called("changeMember")).toEqual([["changeMember", "remove", "m2"]]);
    const after = await (await get("/members", cookie)).text();
    expect(after).toContain('<span class="chip failed">Closed</span> by an admin, deleted on');
    expect(after).toContain(`>${day}</time>`);
    expect(after).toContain('action="/members/m2/restore"');
    expect(after).not.toContain('href="/members/m2/remove"');
    expect(after).not.toContain('action="/members/m2/pause"');
    // It is closed already, so the step before has nothing to ask.
    expect((await get("/members/m2/remove", cookie)).status).toBe(404);
    const overview = await (await get("/", cookie)).text();
    expect(overview).toContain("<b>1</b>member, 1 of them an admin");
    expect(overview).toContain("<b>1</b>account closed and waiting to be deleted");

    expect((await post("/members/m2/restore", cookie)).status).toBe(303);
    expect(await (await get("/members", cookie)).text()).toContain('action="/members/m2/pause"');
  });

  it("says who closed an account, and offers nothing once its time has passed", async () => {
    const cookie = await signIn();
    const member = library.membersList[1];
    if (!member) throw new Error("no member");
    Object.assign(member, { state: "leaving", closedBy: "member", removalAt: Date.now() - 1000 });
    const html = await (await get("/members", cookie)).text();
    expect(html).toContain("by the member, deleted on");
    expect(html).toContain("Being deleted");
    expect(html).not.toContain('action="/members/m2/');
  });

  it("sends an invite to an address, and shows no link when it was e-mailed", async () => {
    const cookie = await signIn();
    const made = await post("/invites", cookie, { email: " lin@example.test ", note: " for Lin " });
    expect(made.status).toBe(200);
    const html = await made.text();
    expect(called("createInvite")).toEqual([
      ["createInvite", { email: "lin@example.test", note: "for Lin" }],
    ]);
    expect(html).toContain("Sent to lin@example.test.");
    // The link is in the message only.
    expect(html).not.toContain("register#invite=");
    const after = await (await get("/invites", cookie)).text();
    expect(after).toContain("lin@example.test");
    expect(after).toContain("(for Lin)");
    expect(after).toContain('<td data-label="Sent by"><a href="/members/owner">Owner</a></td>');

    // The portal invites by address: without one, nothing is asked of the service.
    const none = await post("/invites", cookie, { note: "nobody" });
    expect(none.status).toBe(400);
    expect(await none.text()).toContain("Give the e-mail address to invite.");
    expect(called("createInvite").length).toBe(1);
    const bad = await post("/invites", cookie, { email: "not an address" });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("That is not an e-mail address");
    // Without a note, none is sent; and an address is invited once.
    const again = await post("/invites", cookie, { email: "lin@example.test", note: "" });
    expect(called("createInvite").at(-1)).toEqual(["createInvite", { email: "lin@example.test" }]);
    expect(again.status).toBe(409);
    expect(await again.text()).toContain("already has an account or an open invite");
  });

  it("shows the link once when the message could not be sent", async () => {
    const cookie = await signIn();
    library.mail = false;
    const made = await post("/invites", cookie, { email: "ada@example.test" });
    expect(made.status).toBe(200);
    const html = await made.text();
    expect(html).toContain("The message could not be sent.");
    expect(/register#invite=secret-inv-\d+/.exec(html)?.[0]).toBeTruthy();
    const after = await (await get("/invites", cookie)).text();
    expect(after).not.toContain("register#invite=");
    expect(after).toContain("Not e-mailed");
  });

  it("sets the ceiling on members and a new member's invitations", async () => {
    const cookie = await signIn();
    const html = await (await get("/invites", cookie)).text();
    expect(html).toMatch(/name="memberCeiling"[^>]*value="25"/);
    expect(html).toMatch(/name="newMemberInvites"[^>]*value="3"/);
    const set = await post("/invites/limits", cookie, {
      memberCeiling: "40",
      newMemberInvites: "5",
    });
    expect(set.status).toBe(303);
    expect(set.headers.get("Location")).toBe("/invites?done=limits-saved#limits");
    expect(called("setLimits")).toEqual([
      ["setLimits", { memberCeiling: 40, newMemberInvites: 5 }],
    ]);
    expect(await (await get("/invites", cookie)).text()).toMatch(
      /name="memberCeiling"[^>]*value="40"/,
    );
    expect(await (await get("/", cookie)).text()).toContain("under the ceiling of 40");
    const bad = await post("/invites/limits", cookie, {
      memberCeiling: "0",
      newMemberInvites: "5",
    });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("The ceiling is a whole number from 1 to 10,000.");
  });

  it("shows each member's address and sets the invitations they have left", async () => {
    const cookie = await signIn();
    const html = await (await get("/members", cookie)).text();
    expect(html).toContain("owner@example.test");
    expect(html).toContain('m2@example.test <span class="chip">Not confirmed</span>');
    expect(html).toMatch(/action="\/members\/m2\/invites"[\s\S]*?name="left"[^>]*value="0"/);
    const set = await post("/members/m2/invites", cookie, { left: "4" });
    expect(set.status).toBe(303);
    expect(set.headers.get("Location")).toBe("/members?done=invitations-set#member-m2");
    expect(called("setInvites")).toEqual([["setInvites", "m2", 4]]);
    expect(await (await get("/members", cookie)).text()).toMatch(
      /action="\/members\/m2\/invites"[\s\S]*?name="left"[^>]*value="4"/,
    );
    const bad = await post("/members/m2/invites", cookie, { left: "500" });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("from 0 to 100 invitations");
    expect((await post("/members/nobody/invites", cookie, { left: "1" })).status).toBe(404);
  });

  it("shows what each member spent against their allowance, and sets one", async () => {
    const cookie = await signIn();
    const html = await (await get("/fair-use", cookie)).text();
    // The month so far, for everyone: 12.40 and 10.25 of the ceiling of 150.
    expect(html).toContain("December 2026: €22.65 of €150.00");
    expect(html).not.toContain("The ceiling is reached");
    expect(html).toMatch(/<td class="num" data-label="Spent this month">€12\.40<\/td>/);
    expect(html).toMatch(/action="\/fair-use\/m2\/allowance"[\s\S]*?name="eur"[^>]*value="10"/);
    // An account past its allowance is marked; one within it is not.
    expect(html).toContain('<span class="chip">Work on request waits</span>');
    expect(html).toContain('<span class="muted">Everything runs</span>');
    // What each account keeps in files, once it was measured, and the mark of one at the limit.
    expect(html).toContain(
      `<td class="num" data-label="Kept in files">${size(3_420_000_000)}</td>`,
    );
    expect(html).toContain('<span class="muted">Not measured yet</span>');
    expect(html).not.toContain("No room for more files");
    library.stored.m2 = { storedBytes: 10_000_000_000, measuredAt: T0 };
    expect(await (await get("/fair-use", cookie)).text()).toContain(
      `${size(10_000_000_000)} <span class="chip">No room for more files</span>`,
    );
    const set = await post("/fair-use/m2/allowance", cookie, { eur: "25.5" });
    expect(set.status).toBe(303);
    expect(set.headers.get("Location")).toBe("/fair-use?done=allowance-set#member-m2");
    expect(called("setAllowance")).toEqual([["setAllowance", "m2", 25.5]]);
    expect(await (await get("/fair-use", cookie)).text()).toMatch(
      /action="\/fair-use\/m2\/allowance"[\s\S]*?name="eur"[^>]*value="25.5"/,
    );
    const bad = await post("/fair-use/m2/allowance", cookie, { eur: "5000" });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("from 0 to 1000 euros a month");
    // An empty box is no amount, and never an allowance of nothing.
    const empty = await post("/fair-use/m2/allowance", cookie, { eur: "" });
    expect(empty.status).toBe(400);
    expect(library.spend.m2?.allowanceEur).toBe(25.5);
    expect((await post("/fair-use/nobody/allowance", cookie, { eur: "1" })).status).toBe(404);
  });

  it("pages through the accounts when one answer does not hold them all", async () => {
    const cookie = await signIn();
    // One answer lists everybody: there is nothing to page through.
    const whole = await (await get("/fair-use", cookie)).text();
    expect(whole).not.toContain("The next accounts");
    expect(whole).not.toContain('name="from"');
    library.fairUsePage = 1;
    const first = await (await get("/fair-use", cookie)).text();
    expect(first).toContain(
      "Accounts 1 to 1 of 2, those held back first and then by the share of the allowance used.",
    );
    expect(first).toContain('<a href="/fair-use?from=1">The next accounts</a>');
    expect(first).not.toContain("The first accounts");
    expect(first).not.toContain('action="/fair-use/owner/allowance"');
    // The month's total is everyone's on every page.
    expect(first).toContain("December 2026: €22.65 of €150.00");
    const second = await (await get("/fair-use?from=1", cookie)).text();
    expect(second).toContain("Accounts 2 to 2 of 2");
    expect(second).toContain('<a href="/fair-use">The first accounts</a>');
    expect(second).not.toContain("The next accounts");
    expect(second).toContain("December 2026: €22.65 of €150.00");
    // A change on a later page comes back to that page, taken or refused.
    expect(second).toMatch(/action="\/fair-use\/owner\/allowance"[\s\S]*?name="from" value="1"/);
    const set = await post("/fair-use/owner/allowance", cookie, { eur: "12", from: "1" });
    expect(set.status).toBe(303);
    expect(set.headers.get("Location")).toBe("/fair-use?from=1&done=allowance-set#member-owner");
    const bad = await post("/fair-use/owner/allowance", cookie, { eur: "5000", from: "1" });
    expect(bad.status).toBe(400);
    const refused = await bad.text();
    expect(refused).toContain("from 0 to 1000 euros a month");
    expect(refused).toContain("Accounts 2 to 2 of 2");
    // Past the last account, and a start that is no count of accounts.
    expect(await (await get("/fair-use?from=7", cookie)).text()).toContain(
      "No account from here on: there are 2.",
    );
    library.calls = [];
    for (const from of ["-1", "1.5", "abc", "99999999999999999999", ""])
      await get(`/fair-use?from=${from}`, cookie);
    expect(called("fairUse").map((call) => call[1])).toEqual([0, 0, 0, 0, 0]);
  });

  it("sets the allowance of a new member, the ceiling and a day's limits", async () => {
    const cookie = await signIn();
    const html = await (await get("/fair-use", cookie)).text();
    expect(html).toMatch(/name="newMemberAllowanceEur"[^>]*value="10"/);
    expect(html).toMatch(/name="ceilingEur"[^>]*value="150"/);
    expect(html).toMatch(/name="dailySaves"[^>]*value="300"/);
    expect(html).toMatch(/name="dailyXPosts"[^>]*value="200"/);
    expect(html).toMatch(/name="storageGb"[^>]*value="10"/);
    const form = {
      newMemberAllowanceEur: "5",
      ceilingEur: "20",
      dailySaves: "100",
      dailyXPosts: "50",
      storageGb: "2.5",
    };
    // A ceiling under what is spent is saved after a second step (test/members.test.ts).
    const set = await post("/fair-use", cookie, { ...form, sure: "ceilingEur" });
    expect(set.status).toBe(303);
    expect(set.headers.get("Location")).toBe("/fair-use?done=fair-use-saved#settings");
    expect(called("setFairUse")).toEqual([
      [
        "setFairUse",
        {
          newMemberAllowanceEur: 5,
          ceilingEur: 20,
          dailySaves: 100,
          dailyXPosts: 50,
          storageGb: 2.5,
        },
      ],
    ]);
    // Everyone's 22.65 is now past the ceiling of 20, and the page says what that does.
    const after = await (await get("/fair-use", cookie)).text();
    expect(after).toContain("December 2026: €22.65 of €20.00");
    expect(after).toContain("The ceiling is reached");
    // The owner's 3.4 GB is past the new limit of 2.5, and the page marks it.
    expect(after).toContain("Up to 2.5 GB an");
    expect(after).toContain(
      `${size(3_420_000_000)} <span class="chip">No room for more files</span>`,
    );
    const bad = await post("/fair-use", cookie, { ...form, dailySaves: "" });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("An allowance is from 0 to 1000 euros.");
    expect(library.fairUseSettings.dailySaves).toBe(100);
  });

  /** A week of figures ending on the stand-in's day, as the roll-up would answer them. */
  const week =
    (
      figures: Record<string, number[]>,
      counted = 7,
      month = { spentMicroEur: 0, ceilingMicroEur: 150_000_000 },
    ) =>
    () => {
      const today = T0 - (T0 % 86_400_000);
      return {
        days: Array.from({ length: 7 }, (_, i) => today - (6 - i) * 86_400_000),
        closed: [true, true, true, true, true, true, false],
        rolledAt: T0,
        figures: {
          // The count of members is what says a day was counted.
          members: Array.from({ length: 7 }, (_, i) => (i >= 7 - counted ? 4 : 0)),
          ...figures,
        },
        month,
        before: null,
        groups: demoGroups(T0),
      };
    };

  it("shows counts, sums and durations from the roll-up", async () => {
    const cookie = await signIn();
    library.figures = week(
      {
        "members.joined": [0, 0, 0, 0, 1, 0, 0],
        "members.active": [0, 0, 2, 3, 4, 1, 1],
        "members.removed": [0, 0, 0, 1, 0, 0, 0],
        items: [0, 0, 90, 92, 96, 99, 101],
        "items.saved": [0, 0, 3, 2, 4, 3, 2],
        bytes: [0, 0, 0, 0, 0, 0, 1_500_000_000],
        "pipeline.snapshot.done": [0, 0, 3, 2, 3, 1, 1],
        "pipeline.snapshot.timed": [0, 0, 3, 2, 3, 1, 1],
        "pipeline.snapshot.ms": [0, 0, 7_500, 5_000, 7_500, 2_500, 2_500],
        "pipeline.snapshot.failed": [0, 0, 0, 0, 1, 1, 0],
        "failures.blocked": [0, 0, 0, 0, 1, 1, 0],
        "runs.review": [0, 0, 1, 1, 1, 0, 0],
        "runs.sweep": [0, 0, 0, 0, 0, 1, 0],
        "runs.all.failed": [0, 0, 0, 0, 1, 0, 0],
        "runs.all.ms": [0, 0, 30_000, 30_000, 30_000, 30_000, 0],
        "runs.all.calls": [0, 0, 4, 4, 4, 4, 0],
        "calls.summarise": [0, 0, 3, 2, 3, 1, 1],
        "spend.summarise": [0, 0, 300_000, 200_000, 300_000, 100_000, 100_000],
        // Two of the ten calls were booked before the time of one was (decision 1803).
        "timed.summarise": [0, 0, 1, 2, 3, 1, 1],
        "ms.summarise": [0, 0, 3_000, 6_000, 9_000, 3_000, 3_000],
        "fallback.summarise": [0, 0, 0, 0, 1, 0, 0],
        "upkeep.trials.calls": [0, 0, 0, 0, 2, 0, 0],
        "upkeep.trials.spend": [0, 0, 0, 0, 40, 0, 0],
        "calls.x": [0, 0, 0, 0, 1, 1, 0],
        "x.posts": [0, 0, 0, 0, 2, 3, 0],
        "spend.x": [0, 0, 0, 0, 100_000, 150_000, 0],
        // The app brought an old Article up to date by itself: no member's, and in the sums.
        "upkeep.x.reads": [0, 0, 1, 0, 0, 0, 0],
        "upkeep.x.posts": [0, 0, 4, 0, 0, 0, 0],
        "upkeep.x.spend": [0, 0, 200_000, 0, 0, 0, 0],
        "calls.transcribe": [0, 0, 0, 0, 0, 1, 0],
        "transcribe.seconds": [0, 0, 0, 0, 0, 754, 0],
        "spend.transcribe": [0, 0, 0, 0, 0, 2_000, 0],
        // What the integrations gateway counted as it happened: requests, failures and time.
        "integrations.x.calls": [0, 0, 3, 0, 3, 2, 0],
        "integrations.x.failed": [0, 0, 0, 0, 1, 0, 0],
        "integrations.x.ms": [0, 0, 1_200, 0, 1_200, 800, 0],
        "integrations.transcripts.calls": [0, 0, 0, 0, 0, 1, 0],
        "integrations.transcripts.ms": [0, 0, 0, 0, 0, 52_000, 0],
        "jobs.stalled.ok": [0, 0, 96, 96, 96, 95, 38],
        "jobs.stalled.failed": [0, 0, 0, 0, 0, 1, 0],
        "jobs.stalled.ms": [0, 0, 24_000, 24_000, 24_000, 24_000, 9_500],
        "app.ios.unnamed": [0, 1, 0, 0, 0, 0, 0],
        "app.ios.other": [0, 0, 1, 0, 0, 0, 0],
        "app.ios.1.9 (12)": [0, 2, 3, 1, 0, 0, 0],
        "app.ios.1.10 (20)": [0, 0, 0, 1, 2, 2, 1],
      },
      5,
    );
    const html = await (await get("/statistics?days=7", cookie)).text();
    expect(called("statistics")).toEqual([["statistics", 7]]);
    // Who comes back: a share with the numbers it is made of, and a week that is not over.
    expect(html).toContain('<h2 id="comes-back">Who comes back</h2>');
    expect(html).toContain('91%<div class="muted">20 of 22</div>');
    expect(html).toContain('36%<div class="muted">8 of 22 so far</div>');
    expect(html).toContain("1 month is left out for that, of Everyone too.");
    expect(html).toContain("€0.58");
    // The headline figures, each with its line a day and what the line says in words.
    expect(html).toContain("<b>4</b>members now, 1 joined in these 7 days");
    expect(html).toContain("<b>14</b>items saved, of 101 kept in every library together");
    expect(html).toContain("<b>€1.45</b>spent on model calls and posts read from X");
    expect(html).toContain("<b>4</b>runs of the Librarian and the Publicist, 1 of them failed");
    expect(html).toContain("<b>2</b>of 12 stages of the pipeline failed");
    expect(html).toContain("<b>2.5</b>members used their library on an average day");
    expect(html.match(/<svg class="spark"/g)).toHaveLength(6);
    expect(html).toContain(
      'aria-label="Items saved, a day, 13 Dec to 19 Dec: from 0 to 4, today 2 so far."',
    );
    expect(html).toContain("<title>17 Dec: 4</title>");
    expect(html).toContain("<title>19 Dec: €0.10 so far</title>");
    // Members: use of a day is a mean over the days that are over and counted, never a sum.
    const row = (name: string, ...cells: string[]) =>
      `<th scope="row">${name}</th>${cells.map((cell) => `<td class="num">${cell}</td>`).join("")}`;
    expect(html).toContain(row("Accounts deleted", "1"));
    // The versions of the iPhone app, the newest first, though their names have dots.
    expect(html).toContain(row("Before versions were told", "1"));
    expect(html).toContain(row("1.9 (12)", "3"));
    const order = ["1.10 (20)", "1.9 (12)", "Other versions", "Before versions were told"];
    const places = order.map((name) => html.indexOf(`<th scope="row">${name}</th>`));
    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    expect(html).toContain(row("Used their library, on an average day", "2.5"));
    expect(html).toContain(row("Used their library, on the busiest day", "4"));
    expect(html).toContain(row("Kept in files now", "1.5 GB"));
    // The pipeline: a stage's count, its failures and its mean time; a stage that never ran.
    expect(html).toMatch(
      /Snapshot<div class="muted">[^<]*<\/div><\/th><td class="num">10<\/td><td class="num">2<\/td><td class="num">2\.5 s<\/td>/,
    );
    expect(html).toMatch(
      /Visual pass<div class="muted">[^<]*<\/div><\/th><td class="num">0<\/td><td class="num">0<\/td><td class="num">–<\/td>/,
    );
    expect(html).toContain(row("The site answered with a bot check", "2"));
    expect(html).not.toContain("A model call failed or was held");
    // The Librarian: by kind, most first; a kind the page has no words for keeps its own.
    expect(html).toContain("A run took 30 s on average and made 4.0 model calls.");
    expect(html.indexOf(row("Daily review", "3"))).toBeGreaterThan(0);
    expect(html.indexOf(row("sweep", "1"))).toBeGreaterThan(html.indexOf(row("Daily review", "3")));
    // Spend and the other services.
    expect(html).toContain(row("Summaries and Topics", "10", "3.0 s", "1", "€1.00"));
    expect(html).toContain(row("Posts read from X", "2", "–", "0", "€0.25"));
    expect(html).toContain(row("Transcripts", "1", "–", "0", "under €0.01"));
    expect(html).toContain(row("Articles from X brought up to date", "1", "–", "–", "€0.20"));
    expect(html).toContain(row("Models tried before they were set", "2", "–", "–", "under €0.01"));
    expect(html).toContain(row("Everything", "16", "–", "1", "€1.45"));
    // The outside services: the gateway's calls, failures and mean time, what came back, and
    // what was booked. A service never called shows none; page rendering books nothing.
    const service = (id: string, name: string) => `<a href="/integrations#${id}">${name}</a>`;
    expect(html).toContain(row(service("x", "X"), "8", "1", "400 ms", "9 posts", "€0.45"));
    expect(html).toContain(row(service("websearch", "Web search"), "0", "0", "–", "–", "€0.00"));
    expect(html).toContain(row(service("rendering", "Page rendering"), "0", "0", "–", "–", "–"));
    expect(html).toContain(
      row(
        service("transcripts", "Transcripts"),
        "1",
        "0",
        "52 s",
        "12 min 34 s of sound",
        "under €0.01",
      ),
    );
    expect(html).not.toContain("not counted yet: nothing records them");
    expect(html).toContain(row("Stalled saves", "422", "1", "250 ms"));
    // Day by day, newest first: today so far, a day that is over, and one not counted yet.
    expect(html).toMatch(
      /19 Dec<\/time><span class="muted"> so far<\/span><\/th><td class="num">4<\/td><td class="num">1<\/td><td class="num">2<\/td>/,
    );
    expect(html).toMatch(
      /17 Dec<\/time><\/th><td class="num">4<\/td><td class="num">4<\/td><td class="num">4<\/td><td class="num">3<\/td><td class="num">1<\/td><td class="num">1<\/td><td class="num">6<\/td><td class="num">€0\.40<\/td>/,
    );
    expect(html).toMatch(/14 Dec<\/time><\/th><td colspan="8" class="muted">Not counted yet<\/td>/);
    expect(html.indexOf("19 Dec</time>")).toBeLessThan(html.indexOf("18 Dec</time>"));
  });

  it("shows how far each limit is, and what the tables weigh", async () => {
    const cookie = await signIn();
    const last = (value: number) => [0, 0, 0, 0, 0, 0, value];
    library.figures = week(
      {
        items: last(100),
        "capacity.database.bytes": last(2_450_000_000),
        "capacity.vectors": last(210),
        "capacity.queue.backlog": [0, 0, 0, 0, 0, 9, 0],
        "capacity.queue.peak": [0, 0, 3, 41, 0, 9, 2],
        "capacity.table.contents.rows": last(100),
        "capacity.table.contents.bytes": last(2_000_000),
        "capacity.table.contents.weighed": last(1),
        "capacity.table.changes.rows": last(6_800),
        "capacity.table.changes.bytes": last(9_000_000),
        "capacity.table.changes.weighed": last(1),
        // Emptied since: today's weighing found nothing, and that is what the page says.
        "capacity.table.usage.rows": [0, 0, 0, 0, 0, 5_000, 0],
        "capacity.table.usage.bytes": [0, 0, 0, 0, 0, 400_000, 0],
        "capacity.table.usage.weighed": [0, 0, 0, 0, 0, 1, 1],
        // Not weighed today (its statement failed, or is still to come): yesterday's stands.
        "capacity.table.pages.rows": [0, 0, 0, 0, 0, 1_200, 0],
        "capacity.table.pages.bytes": [0, 0, 0, 0, 0, 3_000_000, 0],
        "capacity.table.pages.weighed": [0, 0, 0, 0, 0, 1, 0],
        // And `events` was never weighed in these days.
      },
      7,
      { spentMicroEur: 12_500_000, ceilingMicroEur: 150_000_000 },
    );
    const html = await (await get("/statistics?days=7", cookie)).text();
    const row = (name: string, ...cells: string[]) =>
      `<th scope="row">${name}</th>${cells.map((cell) => `<td class="num">${cell}</td>`).join("")}`;
    expect(html).toContain(row("The database", "2.5 GB", "10.0 GB", "24.5%"));
    expect(html).toContain(row("Vectors in the search index", "210", "20,000,000", "under 0.1%"));
    expect(html).toContain(
      row("Members, each a namespace of the index", "4", "50,000", "under 0.1%"),
    );
    expect(html).toContain(row("Spent this month, of the ceiling", "€12.50", "€150.00", "8.3%"));
    // The queue now is today's measurement, and zero is a measurement.
    expect(html).toContain(row("Now", "0"));
    expect(html).toContain(row("The most a count found, in these 7 days", "41"));
    // The heaviest table first, with what it is for each item kept.
    expect(html).toContain(
      row("The record of changes, for the apps to follow", "6,800", "9.0 MB", "90.0 kB"),
    );
    expect(html.indexOf("The record of changes")).toBeLessThan(
      html.indexOf("The text of saved items"),
    );
    expect(html).not.toContain("5,000");
    expect(html).toContain(row("The ledger of calls", "0", "0 bytes", "–"));
    expect(html).toContain(row("Encyclopedia pages", "1,200", "3.0 MB", "30.0 kB"));
    expect(html).toContain(row("What members did, for the Librarian to learn from", "–", "–", "–"));
    // A table with no weight comes after those that have one, an emptied one included.
    expect(html.indexOf("The ledger of calls")).toBeLessThan(
      html.indexOf("What members did, for the Librarian to learn from"),
    );
    expect(html).toContain("2.5 GB now, which is 24.5 MB for each item");
    // Nothing is near its limit, so no line says so.
    expect(html).not.toContain('role="status"');
    // And nobody's library is in a store of its own, so nothing is said of stores.
    expect(html).not.toContain("Libraries in stores of their own");
    // The database is said from half, where the vectors at the same share are not yet.
    library.figures = week(
      {
        items: last(100),
        "capacity.database.bytes": last(5_500_000_000),
        "capacity.vectors": last(11_000_000),
      },
      7,
      { spentMicroEur: 0, ceilingMicroEur: 150_000_000 },
    );
    const half = await (await get("/statistics?days=7", cookie)).text();
    expect(half.match(/role="status"/g)).toHaveLength(1);
    expect(half).toContain("<b>The database</b>: 5.5 GB of 10.0 GB, 55%.");
    expect(half).toContain("where a library lives has to be decided by now");

    // Libraries in stores of their own: what the stores said of themselves, as sums.
    library.figures = week(
      {
        items: last(100),
        stores: last(3),
        "stores.bytes": last(9_600_000_000),
        "stores.near": last(1),
      },
      7,
      { spentMicroEur: 0, ceilingMicroEur: 150_000_000 },
    );
    const own = await (await get("/statistics?days=7", cookie)).text();
    expect(own).toContain(row("Libraries in a store of their own", "3"));
    expect(own).toContain(row("They hold, together", "9.6 GB"));
    expect(own).toContain(row("A store holds, on average", "3.2 GB"));
    expect(own).toContain(row("A store holds at most", "10.0 GB"));
    expect(own).toContain(row("Stores past 70% of that", "1"));
    expect(own.match(/role="status"/g)).toHaveLength(1);
    expect(own).toContain("<b>Stores near what one holds</b>: 1 of 3, each past 70% of 10.0 GB.");

    // A day with the file's size and no weighing yet (the first hour after a deploy): the day
    // before answers, and where no day was weighed a table shows no weight, not none.
    library.figures = week(
      {
        items: last(100),
        "capacity.database.bytes": [0, 0, 0, 0, 0, 2_000_000, 2_450_000_000],
        "capacity.table.changes.rows": [0, 0, 0, 0, 0, 6_800, 0],
        "capacity.table.changes.bytes": [0, 0, 0, 0, 0, 9_000_000, 0],
        "capacity.table.changes.weighed": [0, 0, 0, 0, 0, 1, 0],
      },
      7,
      { spentMicroEur: 0, ceilingMicroEur: 150_000_000 },
    );
    const before = await (await get("/statistics?days=7", cookie)).text();
    expect(before).toContain(
      row("The record of changes, for the apps to follow", "6,800", "9.0 MB", "90.0 kB"),
    );
    library.figures = week(
      { items: last(100), "capacity.database.bytes": last(2_450_000_000) },
      7,
      { spentMicroEur: 0, ceilingMicroEur: 150_000_000 },
    );
    const never = await (await get("/statistics?days=7", cookie)).text();
    expect(never).toContain(row("The record of changes, for the apps to follow", "–", "–", "–"));
  });

  it("says so at the top when a limit is past seventy percent", async () => {
    const cookie = await signIn();
    library.figures = week({ "capacity.database.bytes": [0, 0, 0, 0, 0, 0, 7_100_000_000] }, 7, {
      spentMicroEur: 149_000_000,
      ceilingMicroEur: 150_000_000,
    });
    const html = await (await get("/statistics", cookie)).text();
    expect(html).toContain(
      '<p class="notice" role="status"><b>The database</b>: 7.1 GB of 10.0 GB, 71%. A database cannot be made larger',
    );
    expect(html).toContain("<b>Spent this month, of the ceiling</b>: €149.00 of €150.00, 99.3%.");
    expect(html.match(/role="status"/g)).toHaveLength(2);
    expect(html.indexOf('role="status"')).toBeLessThan(html.indexOf('<div class="grid tiles">'));
  });

  it("offers three periods, and reads thirty days when none of them is asked for", async () => {
    const cookie = await signIn();
    const html = await (await get("/statistics", cookie)).text();
    expect(html).toContain('<a class="button" href="/statistics?days=7">7 days</a>');
    expect(html).toContain(
      '<a class="button" href="/statistics?days=30" aria-current="true">30 days</a>',
    );
    expect(html).toContain("In these 30 days");
    await get("/statistics?days=90", cookie);
    for (const asked of ["5000", "-7", "7.5", "abc", ""])
      await get(`/statistics?days=${asked}`, cookie);
    expect(called("statistics").map((call) => call[1])).toEqual([30, 90, 30, 30, 30, 30, 30]);
  });

  it("says so when nothing has been counted yet", async () => {
    const cookie = await signIn();
    library.figures = null;
    const html = await (await get("/statistics", cookie)).text();
    expect(html).toContain("Nothing has been counted yet.");
    expect(html).not.toContain("<table");
    expect(html).not.toContain("<svg");
  });

  it("says a length of time and a size in the units that fit", () => {
    expect([0, 999, 2_500, 9_960, 59_600, 90_000, 3_599_600, 5_400_000].map(duration)).toEqual([
      "–",
      "999 ms",
      "2.5 s",
      "10 s",
      "1 min",
      "1 min 30 s",
      "1 h",
      "1 h 30 min",
    ]);
    expect(duration(Number.NaN)).toBe("–");
    expect([0, 999, 1_500, 550_800_000, 1_200_000_000].map(size)).toEqual([
      "0 bytes",
      "999 bytes",
      "1.5 kB",
      "551 MB",
      "1.2 GB",
    ]);
  });

  it("withdraws an open invite, and offers that only for open ones", async () => {
    const cookie = await signIn();
    const html = await (await get("/invites", cookie)).text();
    expect(html).toContain('action="/invites/inv-open/revoke"');
    expect(html).not.toContain('action="/invites/inv-used/revoke"');
    expect(html).toContain('Used by <a href="/members/ada">Ada</a>');
    const done = await post("/invites/inv-open/revoke", cookie);
    expect(done.status).toBe(303);
    expect(done.headers.get("Location")).toBe("/invites?done=invite-withdrawn#invite-inv-open");
    expect(await (await get("/invites", cookie)).text()).toContain("Withdrawn");
    const used = await post("/invites/inv-used/revoke", cookie);
    expect(used.status).toBe(409);
    expect(await used.text()).toContain("already been used");
  });

  it("lists what members asked about their data, the overdue one marked, and answers one once", async () => {
    const cookie = await signIn();
    const overview = await (await get("/", cookie)).text();
    expect(overview).toContain("<b>2</b>requests about personal data to answer");
    expect(overview).toContain('<span class="chip failed">1 overdue</span>');
    let html = await (await get("/data-requests", cookie)).text();
    expect(html.match(/chip failed">Overdue/g)).toHaveLength(1);
    expect(html).toContain("Please delete &lt;b&gt;what the logs hold&lt;/b&gt; about me.");
    expect(html).toContain("It has one now.");
    expect(html).not.toContain('action="/data-requests/data-3/answer"');

    const sent = await post("/data-requests/data-1/answer", cookie, {
      answer: "They are gone.",
      step: "send",
    });
    expect(sent.status).toBe(303);
    expect(sent.headers.get("Location")).toBe("/data-requests?done=answered#request-data-1");
    expect(called("answerDataRequest")).toEqual([
      ["answerDataRequest", "data-1", "They are gone."],
    ]);
    html = await (await get("/data-requests", cookie)).text();
    expect(html).not.toContain("chip failed");
    expect(html).toContain("They are gone.");
    const again = await post("/data-requests/data-1/answer", cookie, {
      answer: "Again.",
      step: "send",
    });
    expect(again.status).toBe(404);
    expect(await again.text()).toContain("This request is gone or was answered already.");
    expect((await post("/data-requests/data-2/answer", cookie)).status).toBe(400);
  });

  it("lists the requests for an invitation, oldest first, with what is known of each address", async () => {
    const cookie = await signIn();
    const overview = await (await get("/", cookie)).text();
    expect(overview).toContain("<b>2</b>requests for an invitation wait for your answer");
    const html = await (await get("/requests", cookie)).text();
    expect(html).toContain('aria-current="page">Requests<span class="count">');
    expect(html.indexOf("ada@example.test")).toBeLessThan(html.indexOf("m2@example.test"));
    // What a stranger typed is shown as text, whatever is in it.
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; A friend of Grace.");
    expect(html).not.toContain("<img");
    // When it was asked, and the day it is deleted unanswered: 90 days later.
    expect(html).toContain("2026-12-19 09:30 UTC");
    expect(html).toContain(">2027-03-19</time>");
    // An address that has an account cannot be approved: only declined.
    expect(html).toContain("Already a member");
    expect(html).toContain('action="/requests/req-1/approve"');
    expect(html).toContain('href="/requests/decline?id=req-1"');
    expect(html).not.toContain('action="/requests/req-2/approve"');
    expect(html).toContain('href="/requests/decline?id=req-2"');
    expect(html).toContain("<strong>Open.</strong>");
    expect(html).toContain("2 of 100 places are taken");
  });

  it("approves a request with an invite e-mailed to its address", async () => {
    const cookie = await signIn();
    const approved = await post("/requests/req-1/approve", cookie);
    expect(approved.status).toBe(200);
    expect(called("approveRequest")).toEqual([["approveRequest", "req-1"]]);
    const html = await approved.text();
    expect(html).toContain("Approved: an invite was sent to ada@example.test.");
    // The link is in the message only, and the request is gone from the list.
    expect(html).not.toContain("register#invite=");
    expect(html).not.toContain("decline?id=req-1");
    expect(await (await get("/invites", cookie)).text()).toContain("ada@example.test");

    // Pressed again, from a page that still showed it: the request is gone.
    const again = await post("/requests/req-1/approve", cookie);
    expect(again.status).toBe(404);
    expect(await again.text()).toContain("This request is gone");
    // The service decides what can be approved, whatever the page offered.
    const known = await post("/requests/req-2/approve", cookie);
    expect(known.status).toBe(409);
    expect(await known.text()).toContain("Decline the request.");
    expect((await post("/requests/req-2/answer", cookie)).status).toBe(404);
  });

  it("shows the invite's link once when an approval's message could not be sent", async () => {
    const cookie = await signIn();
    library.mail = false;
    const approved = await post("/requests/req-1/approve", cookie);
    expect(approved.status).toBe(200);
    const html = await approved.text();
    expect(html).toContain("Approved, but the message could not be sent.");
    expect(/register#invite=secret-inv-\d+/.exec(html)?.[0]).toBeTruthy();
    expect(await (await get("/requests", cookie)).text()).not.toContain("register#invite=");
  });

  it("declines a request, and closes and opens the form on the homepage", async () => {
    const cookie = await signIn();
    const declined = await post("/requests/decline", cookie, { id: "req-2" });
    expect(declined.status).toBe(303);
    expect(declined.headers.get("Location")).toBe("/requests?done=requests-declined&n=1");
    expect(called("declineRequests")).toEqual([["declineRequests", ["req-2"]]]);
    expect(await (await get("/requests", cookie)).text()).not.toContain("m2@example.test");
    expect((await post("/requests/decline", cookie, { id: "req-2" })).status).toBe(404);

    const closed = await post("/requests/open", cookie, { open: "0" });
    expect(closed.status).toBe(303);
    expect(closed.headers.get("Location")).toBe("/requests?done=form-closed#form");
    expect(called("setRequestsOpen")).toEqual([["setRequestsOpen", false]]);
    const html = await (await get("/requests", cookie)).text();
    expect(html).toContain("<strong>Closed.</strong>");
    expect(html).toContain('name="open" value="1"');
    await post("/requests/open", cookie, { open: "1" });
    expect(called("setRequestsOpen").at(-1)).toEqual(["setRequestsOpen", true]);
    // A post without the form's own value neither opens nor closes.
    await post("/requests/open", cookie, {});
    await post("/requests/open", cookie, { open: "yes" });
    expect(called("setRequestsOpen").length).toBe(2);
    library.requestList = [];
    const none = await (await get("/requests", cookie)).text();
    expect(none).toContain("No request waits.");
    expect(await (await get("/", cookie)).text()).not.toContain("for an invitation");
  });

  it("offers a workload's models best first and sets the one chosen", async () => {
    const cookie = await signIn();
    const html = await (await get("/models", cookie)).text();
    const summarise = html.slice(html.indexOf('id="summarise"'), html.indexOf('id="agent"'));
    expect(summarise).toContain("0.91 on 24 cases, 9 December, measured on an older prompt");
    // Ranked by the workload's score, then the unscored ones by price.
    expect(
      [...summarise.matchAll(/<option value="([^"]+)"[^>]*>[^<]* · /g)].map((m) => m[1]),
    ).toEqual(["anthropic/haiku", "anthropic/sonnet", "mistral/small"]);
    expect(summarise).toContain('<option value="anthropic/sonnet" selected');
    expect(summarise).toContain(
      "Haiku (Anthropic) · 0.95 on 24 cases, 9 December, thinking: a little · $1 in, $5 out per M tokens",
    );
    expect(summarise).toContain("Now: Sonnet · the default");
    expect(summarise).not.toContain("Reset to the default");
    // The Librarian's model takes no fallback, and one that is not on the list says so.
    const agent = html.slice(html.indexOf('id="agent"'), html.indexOf('id="embed"'));
    expect(agent).not.toContain('name="fallback"');
    expect(agent).toContain("custom/unlisted (not on the list)");
    expect(agent).toContain('action="/models/agent/reset"');

    const set = await post("/models/summarise", cookie, {
      model: "anthropic/haiku",
      fallback: "mistral/small",
    });
    expect(set.status).toBe(303);
    expect(set.headers.get("Location")).toBe("/models?done=model-set#summarise");
    expect(called("setModel")).toEqual([
      [
        "setModel",
        "summarise",
        {
          kind: "chat",
          model: "anthropic/haiku",
          fallback: "mistral/small",
          price: { input: 1, output: 5 },
        },
      ],
    ]);
  });

  it("sets how hard an Anthropic model thinks, and no level with a model that takes none", async () => {
    const cookie = await signIn();
    const html = await (await get("/models", cookie)).text();
    const section = (from: string, to: string) =>
      html.slice(html.indexOf(`id="${from}"`), html.indexOf(`id="${to}"`));
    expect(section("summarise", "agent")).toContain('name="effort"');
    // Only the Librarian has a level of its own for Chat.
    expect(section("summarise", "agent")).not.toContain('name="chatEffort"');
    expect(section("agent", "embed")).toContain('name="chatEffort"');

    await post("/models/agent", cookie, {
      model: "anthropic/sonnet",
      effort: "high",
      chatEffort: "low",
    });
    await post("/models/agent", cookie, {
      model: "mistral/small",
      effort: "high",
      chatEffort: "low",
    });
    await post("/models/summarise", cookie, { model: "anthropic/haiku", effort: "no-such" });
    const [sonnet, mistral, haiku] = called("setModel").map((entry) => entry[2]);
    expect(sonnet).toMatchObject({ effort: "high", chatEffort: "low" });
    for (const setting of [mistral, haiku]) {
      expect(setting).not.toHaveProperty("effort");
      expect(setting).not.toHaveProperty("chatEffort");
    }
  });

  it("sets a model that is not on the list from its typed options", async () => {
    const cookie = await signIn();
    await post("/models/embed", cookie, {
      sure: "1",
      other: "1",
      name: "openai/text-embedding-9",
      protocol: "openai",
      dimensions: "1024",
      minSimilarity: "0.35",
      priceInput: "0.02",
      priceOutput: "0",
    });
    expect(called("setModel")[0]?.[2]).toEqual({
      kind: "embedding",
      model: "openai/text-embedding-9",
      protocol: "openai",
      dimensions: 1024,
      minSimilarity: 0.35,
      price: { input: 0.02, output: 0 },
    });
    await post("/models/websearch", cookie, { other: "1", name: "linkup", limit: "8" });
    expect(called("setModel")[1]?.[2]).toEqual({
      kind: "search",
      model: "linkup",
      limit: 8,
      price: { input: 5000, output: 0 },
    });
  });

  it("says why a model could not be used, and changes nothing", async () => {
    const cookie = await signIn();
    const none = await post("/models/summarise", cookie, { model: "@cf/embed" });
    expect(none.status).toBe(400);
    expect(await none.text()).toContain("Choose a model from the list.");
    const unnamed = await post("/models/summarise", cookie, { other: "1", name: " " });
    expect(await unnamed.text()).toContain("Give the model&#39;s name.");
    expect(called("setModel")).toEqual([]);
    const refused = await post("/models/embed", cookie, {
      sure: "1",
      other: "1",
      name: "big/embedder",
      dimensions: "3072",
    });
    expect(refused.status).toBe(400);
    const html = await refused.text();
    expect(html).toContain("That could not be used: the search index holds vectors of 1024");
    expect((await post("/models/no-such-workload", cookie, { model: "x" })).status).toBe(404);
    expect((await post("/models/no-such-workload/reset", cookie)).status).toBe(404);
  });

  it("resets a model, tries a search and restarts re-embedding", async () => {
    const cookie = await signIn();
    const reset = await post("/models/agent/reset", cookie);
    expect(reset.status).toBe(303);
    expect(reset.headers.get("Location")).toBe("/models?done=model-reset#agent");
    expect(called("resetModel")).toEqual([["resetModel", "agent"]]);

    const tried = await post("/models/websearch/try", cookie, { query: "queues" });
    expect(tried.status).toBe(200);
    const html = await tried.text();
    expect(html).toContain("exa answered “queues” with 1 result.");
    expect(html).toContain("On queues");
    const failed = await (await post("/models/websearch/try", cookie, { query: "fail" })).text();
    expect(failed).toContain("exa did not answer: 401 from the provider");
    const short = await post("/models/websearch/try", cookie, { query: "q" });
    expect(short.status).toBe(400);
    expect(await short.text()).toContain("give a query of 2 to 300 characters");
    // "try" and "reembed" are not taken for workloads.
    expect(called("setModel")).toEqual([]);

    const again = await post("/models/embed/reembed", cookie);
    expect(again.status).toBe(303);
    expect(called("restartReembed").length).toBe(1);
  });

  it("shows re-embedding under way, and never loads Models again by itself", async () => {
    const cookie = await signIn();
    library.settings.reembed = {
      model: "@cf/embed",
      done: 3,
      total: 9,
      running: true,
      startedAt: Date.now(),
      finishedAt: null,
    };
    const html = await (await get("/models", cookie)).text();
    expect(html).toContain("Re-embedding every library with Embedder: 3 of 9 done.");
    expect(html).not.toContain('http-equiv="refresh"');
    expect(html).toContain('action="/models/embed/reembed"');
    expect(html).toContain('href="/models/progress"');
    const still = await (await get("/models/progress", cookie)).text();
    expect(still).toContain("3 of 9 done.");
    expect(still).not.toContain('http-equiv="refresh"');
    expect(await (await get("/models/progress?live=1", cookie)).text()).toContain(
      '<meta http-equiv="refresh" content="10;url=/models/progress?live=1"',
    );
    library.settings.reembed = { ...library.settings.reembed, running: false, finishedAt: 1 };
    expect(await (await get("/models/progress?live=1", cookie)).text()).not.toContain(
      'http-equiv="refresh"',
    );
  });

  it("lists the background jobs with their last run and runs one", async () => {
    const cookie = await signIn();
    const html = await (await get("/jobs", cookie)).text();
    expect(html).toContain("could not read [address]");
    expect(html).toContain("by Owner: 2 cards faded, 1 changes card");
    expect(html).toContain('<span class="chip failed">Failed</span>');
    expect(html).not.toContain('http-equiv="refresh"');

    const run = await post("/jobs/bulletin/run", cookie);
    expect(run.status).toBe(303);
    expect(run.headers.get("Location")).toBe("/jobs?done=job-asked#bulletin");
    expect(called("runJob")).toEqual([["runJob", "bulletin"]]);
    const running = await (await get("/jobs", cookie)).text();
    expect(running).toContain("Queued…");
    expect(running).not.toContain('action="/jobs/bulletin/run"');
    // The page stays still unless it is asked to keep itself up to date.
    expect(running).not.toContain('http-equiv="refresh"');
    const live = await (await get("/jobs?live=1&done=job-asked", cookie)).text();
    expect(live).toContain('<meta http-equiv="refresh" content="10;url=/jobs?live=1"');
    // A press on a page that is watched leads back to one.
    const watched = await post("/jobs/bulletin/run", cookie, { live: "1" });
    expect(watched.headers.get("Location")).toMatch(/^\/jobs\?live=1&done=job-/);
    // Pressed twice: the run under way is shown, not a second one started.
    expect((await post("/jobs/bulletin/run", cookie)).status).toBe(303);

    const unknown = await post("/jobs/no-such-job/run", cookie);
    expect(unknown.status).toBe(404);
  });

  it("shows where the libraries live and asks for moves, the admin's own library first", async () => {
    const cookie = await signIn();
    const html = await (await get("/stores", cookie)).text();
    expect(html).toContain('<th scope="row">In the shared database</th><td class="num">14</td>');
    expect(html).toContain("A step failed five times in a row");
    expect(html).toContain("Move my own library");
    expect(html).not.toContain('value="next"');
    expect(html).not.toContain('http-equiv="refresh"');

    // A value the form does not have asks for nothing, and neither does the next group while
    // the admin's own library is the database's.
    expect((await post("/stores/move", cookie, { who: "everyone" })).status).toBe(303);
    expect(called("askMoves")).toEqual([]);
    const early = await post("/stores/move", cookie, { who: "next", sure: "1" });
    expect(early.status).toBe(409);
    expect(await early.text()).toContain("Your own library moves first");

    const mine = await post("/stores/move", cookie, { who: "mine", sure: "1" });
    expect(mine.status).toBe(303);
    expect(mine.headers.get("Location")).toBe("/stores?done=moves-asked&n=1");
    const moving = await (await get("/stores", cookie)).text();
    expect(moving).toContain("1 move under way");
    expect(moving).toContain("Your own library is on its way");
    expect(moving).not.toContain('action="/stores/move"');
    expect(moving).not.toContain('http-equiv="refresh"');
    expect(await (await get("/stores?live=1", cookie)).text()).toContain(
      '<meta http-equiv="refresh" content="10;url=/stores?live=1"',
    );
    // Pressed twice, from a page that was still open: nothing is asked, and the page says so.
    const twice = await post("/stores/move", cookie, { who: "mine", sure: "1" });
    expect(twice.status).toBe(200);
    expect(await twice.text()).toContain("Nothing was asked for");

    // It arrived: the others go a group at a press.
    library.storeState = {
      places: { shared: 13, moving: 0, own: 1 },
      open: 0,
      stuck: 0,
      failed: [],
      mine: "own",
    };
    const arrived = await (await get("/stores", cookie)).text();
    expect(arrived).toContain("Move the next 10 libraries");
    expect(arrived).not.toContain("more than an hour");
    expect((await post("/stores/move", cookie, { who: "next", sure: "1" })).status).toBe(303);
    expect(await (await get("/stores", cookie)).text()).toContain("10 moves under way");
    // Two of them stand still: the page says so.
    library.storeState = { ...library.storeState, stuck: 2 };
    expect(await (await get("/stores", cookie)).text()).toContain(
      "2 moves have been open for more than an hour",
    );
    expect(called("askMoves")).toEqual([
      ["askMoves", "next"],
      ["askMoves", "mine"],
      ["askMoves", "mine"],
      ["askMoves", "next"],
    ]);
  });

  it("sets the oldest version of the iPhone app that is served", async () => {
    const cookie = await signIn();
    const page = await (await get("/iphone-app", cookie)).text();
    expect(page).toContain("Every version of the app is served.");
    expect(page).toContain("1.0 (12)");
    expect((await post("/iphone-app", cookie, { oldest: "new", sure: "1" })).status).toBe(400);
    expect((await post("/iphone-app", cookie, { oldest: "1.1", sure: "1" })).status).toBe(303);
    expect(await (await get("/iphone-app", cookie)).text()).toContain("Versions before 1.1");
    expect((await post("/iphone-app", cookie, { oldest: "" })).status).toBe(303);
    expect(called("setOldestApp").at(-1)).toEqual(["setOldestApp", ""]);
  });

  it("opens sign-up and sets its limits", async () => {
    const cookie = await signIn();
    const closed = await (await get("/sign-up", cookie)).text();
    expect(closed).toContain("Closed: an account is made from an invitation only.");
    expect(closed).toContain("2 of 50 accounts made this way");
    expect(closed).not.toMatch(/name="open"[^>]*checked/);
    const form = { open: "1", ceiling: "80", aDay: "10", allowanceEur: "0.5" };
    expect((await post("/sign-up", cookie, form)).status).toBe(303);
    expect(called("setSignUp")).toEqual([
      ["setSignUp", { open: true, ceiling: 80, aDay: 10, allowanceEur: 0.5 }],
    ]);
    expect(await (await get("/sign-up", cookie)).text()).toMatch(/name="open"[^>]*checked/);
    // An unticked box is not in the form at all: that closes it. A number left out changes nothing.
    const { open: _, ...shut } = form;
    expect((await post("/sign-up", cookie, { ...shut, ceiling: "" })).status).toBe(400);
    expect((await post("/sign-up", cookie, shut)).status).toBe(303);
    expect(await (await get("/sign-up", cookie)).text()).toContain("Closed: an account");
  });

  it("opens and closes the way in for Apple's reviewer, and shows the password once", async () => {
    const cookie = await signIn();
    expect(await (await get("/app-review", cookie)).text()).toContain("Open it");
    expect((await post("/app-review", cookie, { what: "else" })).status).toBe(303);
    expect((await post("/app-review", cookie, { what: "close", sure: "1" })).status).toBe(404);
    const opened = await post("/app-review", cookie, { what: "open" });
    expect(opened.headers.get("Cache-Control")).toContain("no-store");
    expect(await opened.text()).toContain("<code>shown-this-once</code>");
    const later = await (await get("/app-review", cookie)).text();
    expect(later).toContain("Make a new password");
    expect(later).not.toContain("shown-this-once");
    expect((await post("/app-review", cookie, { what: "close", sure: "1" })).status).toBe(303);
    expect(await (await get("/app-review", cookie)).text()).toContain("Open it");
  });

  it("pages through the audit log", async () => {
    const cookie = await signIn();
    const first = await (await get("/audit", cookie)).text();
    expect(first).toContain("{&quot;model&quot;:&quot;anthropic/haiku&quot;}");
    expect(first).toContain('href="/audit?before=41"');
    expect(first).not.toContain(">Newest<");
    const older = await (await get("/audit?before=41", cookie)).text();
    expect(called("audit")).toEqual([
      ["audit", undefined, {}],
      ["audit", "41", {}],
    ]);
    expect(older).toContain(">Newest<");
    expect(older).not.toContain(">Older<");
  });

  it("takes a reading outside the portal into the log, as two choices and no words", async () => {
    const cookie = await signIn();
    // The form stands under the newest records, and on no older page.
    const first = await (await get("/audit", cookie)).text();
    expect(first).toContain('action="/audit/outside"');
    expect(first).toContain('<option value="database">The database</option>');
    expect(first).toContain('<option value="security">A security incident</option>');
    const form = first.slice(first.indexOf('action="/audit/outside"'));
    expect(form).not.toMatch(/<(?:input|textarea)\b[^>]*name="(?!reason|store)/);
    expect(await (await get("/audit?before=41", cookie)).text()).not.toContain("/audit/outside");

    const written = await post("/audit/outside", cookie, { reason: "legal", store: "files" });
    expect(written.status).toBe(303);
    expect(written.headers.get("Location")).toBe("/audit?done=reading-recorded");
    expect(called("recordOutsideRead")).toEqual([["recordOutsideRead", "legal", "files"]]);
    const after = await (await get("/audit", cookie)).text();
    expect(after).toContain("Read a library&#39;s data outside the portal");
    expect(after).toContain("{&quot;reason&quot;:&quot;legal&quot;}");

    // A post that is not the form's own is answered with the page and why, and writes nothing.
    const records = library.log.length;
    const refused = await post("/audit/outside", cookie, { reason: "to have a look", store: "" });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("Choose what was read and why.");
    expect(library.log.length).toBe(records);
  });

  it("asks the service for nothing its contract does not name", () => {
    const stand = Object.getOwnPropertyNames(Library.prototype).filter(
      (name) => name !== "constructor" && name !== "ticket",
    );
    expect(stand.sort()).toEqual([...ADMIN_API_METHODS].sort());
  });
});
