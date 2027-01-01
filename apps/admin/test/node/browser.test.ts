/**
 * The portal's door in a real browser (decision 762). The Worker's tests write `Origin`,
 * `Sec-Fetch-Site` and `Cookie` by hand; here Chromium decides them, which is the only way to
 * know that the portal takes its own forms and its own sign-in, and refuses another site's.
 *
 * The addresses are laid out as deployed. The portal's app runs in this process at
 * `admin.test.localhost`, with the stand-in `AdminService` and the cookies it sets when deployed
 * (`__Host-`, Secure). A second listener is two things to the browser: at `members.test.localhost`
 * the app and the API, another origin on the portal's own site, whose requests carry the portal's
 * cookie; and at `127.0.0.1` a site that has nothing to do with it. Both serve the API's
 * `/admin-sign-in` and a page with a form and a link aimed at the portal.
 */
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { type Browser, type BrowserContext, chromium } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/index";
import { Library } from "../library";

const ASSETS = fileURLToPath(new URL("../../dist/assets", import.meta.url));
/** What the deployed Worker serves as files, before any request reaches its code. */
const FILES: Record<string, string> = {
  "/admin.css": "text/css",
  "/favicon.svg": "image/svg+xml",
  "/favicon.ico": "image/x-icon",
  "/fonts/bricolage-grotesque-latin-opsz-normal.woff2": "font/woff2",
};

let library: Library;
let portal: Server;
let elsewhere: Server;
let PORTAL = "";
/** Another origin on the portal's site, as the web app and the API are. */
let APP = "";
/** Another site altogether. */
let ELSEWHERE = "";
/** The `Cookie` header of the last form posted to the portal. */
let postedWith = "";
let browser: Browser;
let context: BrowserContext;

const listen = (server: Server, host: string) =>
  new Promise<number>((resolve) =>
    server.listen(0, host, () => resolve((server.address() as AddressInfo).port)),
  );

async function body(request: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

/** Answers from the portal's app, with its files from disk as the deployed Worker's assets. */
async function servePortal(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? "/", PORTAL);
  const type = FILES[url.pathname];
  if (type) {
    response.writeHead(200, { "Content-Type": type });
    response.end(await readFile(`${ASSETS}${url.pathname}`));
    return;
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers))
    if (typeof value === "string") headers.set(name, value);
  const sent = await body(request);
  if (request.method === "POST") postedWith = request.headers.cookie ?? "";
  const answer = await app.fetch(
    new Request(url, { method: request.method ?? "GET", headers, ...(sent ? { body: sent } : {}) }),
    {
      ENVIRONMENT: "staging",
      COMMIT: "test",
      ADMIN_ORIGIN: PORTAL,
      API_ORIGIN: APP,
      WEB_ORIGIN: APP,
      BENCH_ORIGIN: APP,
      LIBRARY: library,
    } as unknown as Env,
  );
  const out: Record<string, string | string[]> = {};
  answer.headers.forEach((value, name) => {
    if (name !== "set-cookie") out[name] = value;
  });
  const cookies = answer.headers.getSetCookie();
  if (cookies.length) out["set-cookie"] = cookies;
  response.writeHead(answer.status, out);
  response.end(Buffer.from(await answer.arrayBuffer()));
}

/** Not the portal: the API's hand-off, and a page whose form and link aim at the portal. */
function serveElsewhere(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? "/", APP);
  if (url.pathname === "/admin-sign-in") {
    const state = url.searchParams.get("state") ?? "";
    const to = new URL("/auth", PORTAL);
    to.searchParams.set("ticket", library.ticket(state));
    to.searchParams.set("state", state);
    response.writeHead(302, { Location: to.href });
    response.end();
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html" });
  response.end(`<!doctype html><title>Elsewhere</title>
    <form method="post" action="${PORTAL}/invites">
      <input name="email" value="planted@example.test"><input name="note" value="planted">
      <button>Win a prize</button>
    </form>
    <a href="${PORTAL}/members">A link to the portal</a>`);
}

beforeAll(async () => {
  portal = createServer((request, response) => void servePortal(request, response));
  elsewhere = createServer(serveElsewhere);
  // Chromium answers every name under .localhost with this machine, and counts it as secure.
  PORTAL = `http://admin.test.localhost:${await listen(portal, "127.0.0.1")}`;
  const port = await listen(elsewhere, "127.0.0.1");
  APP = `http://members.test.localhost:${port}`;
  ELSEWHERE = `http://127.0.0.1:${port}`;
  browser = await chromium.launch(
    process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : {},
  );
}, 120_000);

afterAll(async () => {
  await browser?.close();
  portal?.close();
  elsewhere?.close();
});

beforeEach(async () => {
  library = new Library();
  postedWith = "";
  await context?.close();
  context = await browser.newContext();
});

const called = (name: string) => library.calls.filter((call) => call[0] === name);

/** Opens the portal as an admin would: its address, and the sign-in that follows by itself. */
async function open() {
  const page = await context.newPage();
  await page.goto(PORTAL);
  await page.getByRole("heading", { level: 1, name: "Overview" }).waitFor();
  return page;
}

describe("the portal in a browser", () => {
  it("signs in through the other site and back, and keeps its session in a cookie no script and no other site can use", async () => {
    const page = await open();
    expect(new URL(page.url()).origin).toBe(PORTAL);
    const cookies = await context.cookies(PORTAL);
    expect(cookies.map((cookie) => cookie.name)).toEqual(["__Host-admin_session"]);
    expect(cookies[0]).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: "Strict",
      path: "/",
    });
    // As text: it is the page's script, not this Worker's, that reads `document`.
    expect(await page.evaluate("document.cookie")).toBe("");
    expect(library.sessions.size).toBe(1);
  });

  it("takes its own forms", async () => {
    const page = await open();
    await page.getByRole("link", { name: "Invites", exact: true }).first().click();
    await page.getByLabel("E-mail address").fill("ada@example.test");
    await page.getByLabel(/Note to yourself/).fill("for Ada");
    await page.getByRole("button", { name: "Send invite" }).click();
    await page.getByText("Sent to ada@example.test.").waitFor();
    expect(called("createInvite")).toEqual([
      ["createInvite", { email: "ada@example.test", note: "for Ada" }],
    ]);

    await page.getByRole("link", { name: "Background jobs" }).click();
    await page.getByRole("button", { name: "Run now: Bulletin and Chat" }).click();
    await page.getByRole("heading", { level: 1, name: "Background jobs" }).waitFor();
    expect(called("runJob")).toEqual([["runJob", "bulletin"]]);

    // A member is paused by a form, and removed only from the page that says what that does.
    await page.getByRole("link", { name: "Members", exact: true }).first().click();
    await page.getByRole("button", { name: /^Pause: / }).click();
    await page.getByRole("button", { name: /^Resume: / }).waitFor();
    await page.getByRole("link", { name: /^Remove: / }).click();
    await page.getByRole("heading", { level: 1, name: /^Remove / }).waitFor();
    expect(called("changeMember")).toEqual([["changeMember", "pause", "m2"]]);
    await page.getByRole("button", { name: /^Remove / }).click();
    await page.getByRole("button", { name: /^Reopen the account: / }).waitFor();
    expect(called("changeMember")).toEqual([
      ["changeMember", "pause", "m2"],
      ["changeMember", "remove", "m2"],
    ]);

    // A request from the homepage is answered by a form, and so is closing the homepage's form.
    await page.getByRole("link", { name: "Requests", exact: true }).first().click();
    await page
      .getByRole("button", { name: /^Approve: / })
      .first()
      .click();
    await page.getByText(/^Approved: an invite was sent to /).waitFor();
    await page
      .getByRole("button", { name: /^Decline: / })
      .first()
      .click();
    await page.getByText("No request waits.").waitFor();
    await page.getByRole("button", { name: "Close the form" }).click();
    await page.getByRole("button", { name: "Open the form" }).waitFor();
    expect(called("approveRequest")).toEqual([["approveRequest", "req-1"]]);
    expect(called("declineRequest")).toEqual([["declineRequest", "req-2"]]);
    expect(called("setRequestsOpen")).toEqual([["setRequestsOpen", false]]);
  });

  it("shows a shared page as text and hands out its copy as a file, never as a page", async () => {
    const page = await open();
    const refused: string[] = [];
    page.on("console", (message) => {
      if (/Content Security Policy|Refused to/i.test(message.text())) refused.push(message.text());
    });
    await page.getByRole("link", { name: "Reports", exact: true }).first().click();
    await page.getByRole("link", { name: "On saving things" }).click();
    await page.getByRole("heading", { level: 1, name: "On saving things" }).waitFor();
    // The page's text holds a script's markup: it is on the page as words, and nothing ran.
    const text = page.getByRole("region", { name: "The text read from the page" });
    expect(await text.textContent()).toContain("<script>alert(2)</script>");
    expect(await page.locator("script").count()).toBe(0);

    // The copy comes as a download, named by the share, and the portal's page stays where it is.
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download the saved copy" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("shared-page-rep-2.html");
    const saved = await readFile(await download.path());
    expect(new Uint8Array(saved)).toEqual(library.copyBytes);
    expect(called("reportCopy")).toEqual([["reportCopy", "rep-2"]]);
    expect(new URL(page.url()).pathname).toBe("/reports/rep-2");
    expect(context.pages()).toHaveLength(1);
    expect(refused).toEqual([]);

    // A link to the download from the app, which carries the portal's cookie, starts nothing.
    const app = await context.newPage();
    await app.goto(APP);
    await app.evaluate(`(() => {
      const link = document.createElement("a");
      link.href = ${JSON.stringify(`${PORTAL}/reports/rep-2/copy`)};
      link.textContent = "A planted link";
      document.body.append(link);
    })()`);
    await app.getByRole("link", { name: "A planted link" }).click();
    await app.waitForLoadState();
    expect(await app.locator("body").textContent()).toBe("Not found.");
    expect(called("reportCopy").length).toBe(1);
  });

  it("draws the statistics' lines from its stylesheet alone, and its policy refuses nothing of the page", async () => {
    const page = await open();
    // A style or a script the policy refuses is an error in the console, and a line not drawn.
    const refused: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") refused.push(message.text());
    });
    await page.getByRole("link", { name: "Statistics", exact: true }).first().click();
    await page.getByRole("heading", { level: 1, name: "Statistics" }).waitFor();
    expect(called("statistics")).toEqual([["statistics", 30]]);
    const drawn = (await page.evaluate(`[...document.querySelectorAll("svg.spark")].map((svg) => {
      const line = getComputedStyle(svg.querySelector(".spark-line"));
      const dot = getComputedStyle(svg.querySelector(".spark-now"));
      const box = svg.getBoundingClientRect();
      return {
        wide: box.width > 100,
        high: Math.round(svg.querySelector(".spark-line").getBoundingClientRect().height) > 0,
        line: line.strokeWidth,
        kept: line.vectorEffect,
        inked: line.stroke !== "none" && line.fill === "none",
        dot: dot.strokeWidth,
        days: svg.querySelectorAll(".spark-day title").length,
      };
    })`)) as Record<string, unknown>[];
    // Six headline figures, each a line of thirty days that keeps its width however wide its tile.
    expect(drawn).toHaveLength(6);
    for (const spark of drawn)
      expect(spark).toEqual({
        wide: true,
        high: true,
        line: "2px",
        kept: "non-scaling-stroke",
        inked: true,
        dot: "9px",
        days: 30,
      });
    expect(await page.evaluate(`document.querySelectorAll("script, [style]").length`)).toBe(0);
    expect(refused).toEqual([]);
  });

  it("prints its quiet ink and its links where they can be read, in light and in dark (#408)", async () => {
    // The muted ink is the lighter one of decision 1200, 4.5 to 1 on paper and on a card and less
    // on a tint, and a link in the dark theme is the light ink of decision 794: every line of
    // either is measured against what is drawn behind it.
    const inks = {
      light: ["rgb(107, 107, 107)", "rgb(36, 73, 201)"],
      dark: ["rgb(166, 166, 166)", "rgb(143, 184, 255)"],
    };
    for (const scheme of ["light", "dark"] as const) {
      await context.close();
      context = await browser.newContext({ colorScheme: scheme });
      const page = await open();
      let measured = 0;
      for (const path of [
        "/",
        "/members",
        "/fair-use",
        "/statistics",
        "/app-health",
        "/integrations",
        "/feeds",
        "/feeds/feed-2",
        "/reports",
        "/invites",
        "/requests",
        "/data-requests",
        "/models",
        "/jobs",
        "/stores",
        "/app-review",
        "/sign-up",
        "/iphone-app",
        "/audit",
      ]) {
        await page.goto(`${PORTAL}${path}`);
        await page.getByRole("heading", { level: 1 }).waitFor();
        const read = (await page.evaluate(`(() => {
          const rgb = (colour) => (colour.match(/[\\d.]+/g) || []).map(Number);
          const luminance = ([r, g, b]) =>
            [r, g, b]
              .map((c) => c / 255)
              .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
              .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
          const behind = (element) => {
            for (let at = element; at; at = at.parentElement) {
              const [r, g, b, a = 1] = rgb(getComputedStyle(at).backgroundColor);
              if (a === 1) return [r, g, b];
              if (a > 0) return null;
            }
            return null;
          };
          const inks = ${JSON.stringify(inks[scheme])};
          const out = [];
          for (const element of document.querySelectorAll("main *")) {
            const own = [...element.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
            const colour = getComputedStyle(element).color;
            if (!own || !inks.includes(colour)) continue;
            const ground = behind(element);
            const [light, dark] = ground
              ? [luminance(rgb(colour)), luminance(ground)].sort((a, b) => b - a)
              : [0, 0];
            out.push({
              words: element.textContent.trim().slice(0, 40),
              ratio: ground ? Math.round(((light + 0.05) / (dark + 0.05)) * 100) / 100 : 0,
            });
          }
          return out;
        })()`)) as { words: string; ratio: number }[];
        measured += read.length;
        expect(
          read.filter((line) => line.ratio < 4.5),
          `${path} in ${scheme}`,
        ).toEqual([]);
      }
      // The inks are the tokens' own, or nothing was measured and the test says nothing.
      expect(measured, scheme).toBeGreaterThan(40);
    }
  });

  it("keeps every control of a member's row in sight on a laptop and a small one (#750)", async () => {
    const [, member] = library.membersList;
    if (!member) throw new Error("the stand-in has a second member");
    for (let i = library.membersList.length; i < 30; i++)
      library.membersList.push({
        ...member,
        id: `more-${i}`,
        name: `Member ${i}`,
        email: `member.${i}@example.test`,
        lastSignInAt: member.joinedAt,
        passkeys: 2,
        ...(i % 7 === 0 ? { state: "paused" as const } : {}),
      });
    library.membersList.push(
      {
        ...member,
        id: "long",
        name: "Wolfeschlegelsteinhausenbergerdorff-Featherstonehaugh the Younger",
        email: `${"a-very-long-address".repeat(3)}@correspondence.example.test`,
      },
      {
        ...member,
        id: "closed",
        name: "Closed",
        state: "leaving",
        closedBy: "member",
        removalAt: Date.now() + 86_400_000,
      },
    );
    const page = await open();
    for (const width of [1440, 1280, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${PORTAL}/members`);
      // With the forms that are folded away open as well.
      const seen = (await page.evaluate(`(() => {
        for (const folded of document.querySelectorAll("table.members details")) folded.open = true;
        const frame = document.querySelector(".table-wrap");
        const edge = Math.min(frame.getBoundingClientRect().right, innerWidth);
        const controls = [...frame.querySelectorAll("a, button, input:not([type=hidden]), summary")];
        return {
          controls: controls.length,
          out: controls
            .filter((control) => control.getBoundingClientRect().right > edge + 0.5)
            .map((control) => control.getAttribute("aria-label")),
          wider: frame.scrollWidth - frame.clientWidth,
        };
      })()`)) as { controls: number; out: string[]; wider: number };
      expect(seen.controls).toBeGreaterThan(30 * 4);
      expect(seen, `at ${width} pixels`).toMatchObject({ out: [], wider: 0 });
    }
  });

  it("signs out with its own form, and the session is gone", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL(`${PORTAL}/signed-out`);
    expect(library.sessions.size).toBe(0);
    expect(await context.cookies(PORTAL)).toEqual([]);
  });

  it("starts no sign-in for a picture: only a person going to a page is sent to sign in", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL(`${PORTAL}/signed-out`);
    // What a browser's request for an icon would do, were the icon not a file: ask a path behind
    // the door, as a picture. Before this rule that walked the hand-off and signed in again.
    const status = await page.evaluate(
      `new Promise((resolve) => {
        const picture = new Image();
        picture.onload = () => resolve("loaded");
        picture.onerror = () => resolve("refused");
        picture.src = ${JSON.stringify(`${PORTAL}/members`)};
      })`,
    );
    expect(status).toBe("refused");
    expect(library.sessions.size).toBe(0);
    expect(await context.cookies(PORTAL)).toEqual([]);
  });

  it("refuses a form posted from the app's origin, which sends the portal's cookie with it", async () => {
    await open();
    const page = await context.newPage();
    await page.goto(APP);
    const [answer] = await Promise.all([
      page.waitForResponse((response) => response.url() === `${PORTAL}/invites`),
      page.getByRole("button", { name: "Win a prize" }).click(),
    ]);
    // The cookie came along, as it does from any page on the same site: the door is what refused.
    expect(postedWith).toContain("__Host-admin_session=");
    expect(answer.status()).toBe(403);
    expect(called("createInvite")).toEqual([]);
  });

  it("refuses a form posted from another site", async () => {
    await open();
    const page = await context.newPage();
    await page.goto(ELSEWHERE);
    const [answer] = await Promise.all([
      page.waitForResponse((response) => response.url() === `${PORTAL}/invites`),
      page.getByRole("button", { name: "Win a prize" }).click(),
    ]);
    expect(postedWith).toBe("");
    expect(answer.status()).toBe(403);
    expect(called("createInvite")).toEqual([]);
  });

  it("opens the page a link in the app names, as a person's navigation", async () => {
    await open();
    const page = await context.newPage();
    await page.goto(APP);
    await page.getByRole("link", { name: "A link to the portal" }).click();
    await page.getByRole("heading", { level: 1, name: "Members" }).waitFor();
    expect(page.url()).toBe(`${PORTAL}/members`);
  });

  it("signs in again when the link is on another site, where the cookie stays behind", async () => {
    await open();
    const page = await context.newPage();
    await page.goto(ELSEWHERE);
    await page.getByRole("link", { name: "A link to the portal" }).click();
    // No page is shown to a request with no session: the hand-off runs again and ends on the
    // Overview.
    await page.getByRole("heading", { level: 1, name: "Overview" }).waitFor();
    expect(library.sessions.size).toBe(2);
  });

  it("is not read by a script in the app or on another site", async () => {
    await open();
    for (const from of [APP, ELSEWHERE]) {
      const page = await context.newPage();
      await page.goto(from);
      // As text, so that it is typed as the page's script it is and not as this Worker's.
      const read = (await page.evaluate(
        `fetch(${JSON.stringify(`${PORTAL}/members`)}, { credentials: "include", mode: "no-cors" })
          .then((answer) => "answered " + answer.type, (error) => "failed: " + error.name)`,
      )) as string;
      // Opaque at most: the script learns nothing, and the portal asked the service for nothing.
      expect(read === "answered opaque" || read.startsWith("failed")).toBe(true);
      expect(called("members")).toEqual([]);
    }
  });
});
