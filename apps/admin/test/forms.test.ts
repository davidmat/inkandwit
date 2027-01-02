/**
 * What every form of the portal does after it was sent (part 0 of #737): a change says what was
 * done (#740), a refusal keeps what was typed and has the status of its kind (#741, #743), and a
 * page for an error says only what is true (#742).
 */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { DONE, doneWords } from "../src/done";
import { app } from "../src/index";
import { FIELD_WORDS } from "../src/written";
import { Library } from "./library";
import { signedIn } from "./portal";

const FAIR_USE = {
  newMemberAllowanceEur: "10",
  ceilingEur: "150",
  dailySaves: "300",
  dailyXPosts: "200",
  storageGb: "10",
};
const RECIPE = { title: "News", entry: "article", link: "a", date: "", summary: "" };

/** Every change of the portal, with the name its answer gives what was done. */
const CHANGES: [done: string, path: string, form?: Record<string, string>][] = [
  ["paused", "/members/m2/pause"],
  ["resumed", "/members/m2/resume"],
  ["removed", "/members/m2/remove"],
  ["restored", "/members/m2/restore"],
  ["invitations-set", "/members/m2/invites", { left: "4" }],
  ["google-on", "/ways/google", { on: "1" }],
  ["google-off", "/ways/google", { on: "0" }],
  ["allowance-set", "/fair-use/m2/allowance", { eur: "4" }],
  ["fair-use-saved", "/fair-use", FAIR_USE],
  ["letters-sent", "/letters/enrich/resend"],
  ["letters-deleted", "/letters/check/drop", { sure: "1" }],
  ["service-off", "/integrations/x", { on: "0" }],
  ["service-on", "/integrations/x", { on: "1" }],
  ["answered", "/data-requests/data-1/answer", { answer: "Done.", step: "send" }],
  ["message-sent", "/messages", { title: "Hello", words: "All of you.", step: "send" }],
  ["message-withdrawn", "/messages/msg-1/withdraw"],
  ["report-answered", "/reports/rep-2/answer", { what: "fixed", words: "Whole again.", sure: "1" }],
  ["limits-saved", "/invites/limits", { memberCeiling: "30", newMemberInvites: "2" }],
  ["invite-sent-again", "/invites/inv-open/resend"],
  ["invite-withdrawn", "/invites/inv-open/revoke"],
  ["requests-declined", "/requests/decline", { id: "req-1" }],
  ["form-closed", "/requests/open", { open: "0" }],
  ["form-open", "/requests/open", { open: "1" }],
  ["removals-repeated", "/shared-work/repeat", {}],
  ["moves-asked", "/stores/move", { who: "mine", sure: "1" }],
  ["sign-up-saved", "/sign-up", { open: "1", ceiling: "5", aDay: "5", allowanceEur: "1" }],
  ["oldest-set", "/iphone-app", { oldest: "1.2", sure: "1" }],
  ["review-closed", "/app-review", { what: "close", sure: "1" }],
  ["feed-saved", "/feeds/feed-1", RECIPE],
  ["feed-read", "/feeds/feed-1/run"],
  ["feed-paused", "/feeds/feed-1/pause", { paused: "1" }],
  ["feed-resumed", "/feeds/feed-1/pause", { paused: "0" }],
  ["feed-deleted", "/feeds/feed-1/delete", { sure: "1" }],
  ["model-reset", "/models/agent/reset"],
  ["reembed-started", "/models/embed/reembed"],
  ["job-asked", "/jobs/bulletin/run"],
  ["job-busy", "/jobs/bulletin/run"],
  ["reading-recorded", "/audit/outside", { store: "files", reason: "legal" }],
];

describe("after a change", () => {
  it("says what was done, in the words of one list, on the page it comes back to", async () => {
    const portal = await signedIn();
    await portal.post("/app-review", { what: "open" });
    const model = portal.library.settings.catalogue.find((m) => m.kind === "chat")?.model ?? "";
    const said = new Set<string>();
    for (const [done, path, form] of [
      ...CHANGES,
      ["model-set", "/models/summarise", { model }] as const,
    ]) {
      const answer = await portal.post(path, form);
      expect(answer.status, `${path} for ${done}`).toBe(303);
      const to = new URL(answer.headers.get("Location") ?? "", "https://portal.test");
      expect(to.searchParams.get("done"), path).toBe(done);
      const html = await (await portal.get(`${to.pathname}${to.search}`)).text();
      const words = doneWords(done, to.searchParams.get("n") ?? undefined) ?? "no words";
      expect(html, path).toContain(
        `<p class="notice done" role="status">${words.replaceAll("'", "&#39;")}</p>`,
      );
      // The place it was done at is on that page, unless the row went with the change.
      if (to.hash) expect(html, path).toContain(`id="${decodeURIComponent(to.hash.slice(1))}"`);
      said.add(done);
    }
    // A new name needs a change above that leads to it.
    expect([...said].sort()).toEqual(Object.keys(DONE).sort());
  });

  it("says how many messages were sent again", async () => {
    const portal = await signedIn();
    const sent = await portal.post("/letters/enrich/resend");
    expect(sent.headers.get("Location")).toMatch(/^\/app-health\?done=letters-sent&n=\d+#letters$/);
    expect(doneWords("letters-sent", "1")).toBe("1 message was sent again.");
    expect(doneWords("letters-sent", "1200")).toBe("1,200 messages were sent again.");
  });

  it("says nothing an address made up", async () => {
    const portal = await signedIn();
    for (const query of ["done=hacked", "done=toString", "done=letters-sent&n=<b>", "done="]) {
      const html = await (await portal.get(`/app-health?${query}`)).text();
      expect(html, query).not.toContain("notice done");
      expect(html, query).not.toContain("hacked");
    }
  });

  it("says nothing for a link from elsewhere or a typed address, which did not do it", async () => {
    const portal = await signedIn();
    const told = async (from: string) =>
      (await (await portal.get("/members?done=removed", { "Sec-Fetch-Site": from })).text())
        // The notice, and not the words of a member's row.
        .includes("The account is closed. It is deleted for good");
    expect(await told("same-origin")).toBe(true);
    for (const from of ["none", "same-site", "cross-site"])
      expect(await told(from), from).toBe(false);
  });
});

/** A refused form of each that has a field to type in, and what must still be in it. */
const REFUSED: [path: string, form: Record<string, string>, kept: string[]][] = [
  ["/invites", { email: "no address", note: "for Ada" }, ["for Ada"]],
  ["/invites", { email: " ", note: "for Ada" }, ["for Ada"]],
  ["/invites/limits", { memberCeiling: "99999", newMemberInvites: "7" }, ["99999", "7"]],
  ["/members/m2/invites", { left: "777" }, ["777"]],
  ["/fair-use/m2/allowance", { eur: "4321" }, ["4321"]],
  ["/fair-use", { ...FAIR_USE, ceilingEur: "-5", dailySaves: "321" }, ["-5", "321"]],
  ["/sign-up", { ceiling: "99999", aDay: "8", allowanceEur: "1.5" }, ["99999", "8", "1.5"]],
  ["/iphone-app", { oldest: "the new one", sure: "1" }, ["the new one"]],
  [
    "/shared-work",
    { address: "https://a.test/?b=1", removed: "1", sure: "1" },
    ["https://a.test/?b=1"],
  ],
  ["/feeds/feed-1", { ...RECIPE, title: "Renamed", entry: "", link: "a.x" }, ["Renamed", "a.x"]],
  ["/messages", { title: "Only a title" }, ["Only a title"]],
  ["/models/websearch/try", { query: "q" }, ["q"]],
  [
    "/models/embed",
    { sure: "1", other: "1", name: "@cf/other", dimensions: "12", priceInput: "0.5" },
    ["@cf/other", "12", "0.5"],
  ],
];

describe("a form that is refused", () => {
  it("keeps what was typed in every field", async () => {
    for (const [path, form, kept] of REFUSED) {
      const portal = await signedIn();
      const answer = await portal.post(path, form);
      expect(answer.status, path).toBe(400);
      const html = await answer.text();
      expect(html, path).toContain('role="alert"');
      for (const value of kept)
        expect(html, `${path}: ${value}`).toContain(`value="${value.replaceAll("&", "&amp;")}"`);
    }
  });

  it("keeps the choices of the form for a reading outside the portal, and announces the error", async () => {
    const portal = await signedIn();
    const html = await (await portal.post("/audit/outside", { store: "files" })).text();
    expect(html).toMatch(/<option value="files" selected/);
    expect(html).toContain('<p class="error" role="alert">Choose what was read and why.</p>');
  });

  it("keeps the addresses to invite", async () => {
    const portal = await signedIn();
    const one = await portal.post("/invites", { email: "no address" });
    expect(await one.text()).toContain(">no address</textarea>");
    portal.library.createInvites = async () => ({ error: "Too many.", kind: "refused" });
    const several = await portal.post("/invites", { email: "a@b.test\nc@d.test", note: "us" });
    expect(several.status).toBe(400);
    const html = await several.text();
    expect(html).toContain(">a@b.test\nc@d.test</textarea>");
    expect(html).toContain('value="us"');
  });

  it("keeps the answer to a data request, also when the request is gone", async () => {
    const portal = await signedIn();
    const long = "a < b, ".repeat(900);
    const words = long.replaceAll("<", "&lt;").trim();
    portal.library.answerDataRequest = async () => ({ error: "Too long.", kind: "refused" });
    const refused = await portal.post("/data-requests/data-1/answer", {
      answer: long,
      step: "send",
    });
    expect(refused.status).toBe(400);
    const html = await refused.text();
    expect(html.split(words).length - 1).toBe(1);
    expect(html).toMatch(/<textarea id="answer-data-1"[^>]*>a &lt; b/);

    portal.library.answerDataRequest = async () => ({ error: "It is gone.", kind: "missing" });
    const gone = await portal.post("/data-requests/no-more/answer", {
      answer: long,
      step: "send",
    });
    expect(gone.status).toBe(404);
    const shown = await gone.text();
    expect(shown).toContain("What you wrote");
    expect(shown).toContain(words);
  });

  it("has the status of its kind, which the service names", async () => {
    const portal = await signedIn();
    for (const [kind, status] of [
      ["missing", 404],
      ["refused", 400],
      ["taken", 409],
      ["away", 503],
      // An API from before refusals said their kind.
      [undefined, 400],
    ] as const) {
      portal.library.changeMember = async () => ({ error: "No.", kind }) as never;
      expect((await portal.post("/members/m2/pause")).status, String(kind)).toBe(status);
    }
  });

  it("reads an empty number as no number", async () => {
    const portal = await signedIn();
    expect((await portal.post("/members/m2/invites", { left: "" })).status).toBe(400);
    expect(
      (await portal.post("/invites/limits", { memberCeiling: "5", newMemberInvites: "" })).status,
    ).toBe(400);
    expect(portal.library.membersList[1]?.invitesLeft).toBe(0);
  });
});

describe("a form sent after the session ended", () => {
  it("is answered with a page that leads to signing in and shows what was typed", async () => {
    const portal = await signedIn();
    portal.library.sessions.clear();
    const answer = await portal.post("/data-requests/data-1/answer", {
      answer: "A long <b>answer</b>.",
    });
    expect(answer.status).toBe(401);
    expect(answer.headers.get("Cache-Control")).toBe("no-store");
    const html = await answer.text();
    expect(html).toContain("<h1>Your session has ended</h1>");
    expect(html).toContain("Nothing was sent or changed");
    expect(html).toContain('href="/sign-in"');
    expect(html).toContain("A long &lt;b&gt;answer&lt;/b&gt;.</textarea>");
    expect(portal.library.calls).toEqual([]);
  });

  it("does the same when the session ends in the middle of a request", async () => {
    const portal = await signedIn();
    portal.library.createInvite = async () => ({ refused: true });
    const answer = await portal.post("/invites", { email: "ada@example.test", note: "" });
    expect(answer.status).toBe(401);
    const html = await answer.text();
    expect(html).toContain("ada@example.test</textarea>");
    // The form had begun to be taken, so nothing is promised about it.
    expect(html).not.toContain("Nothing was sent or changed");
  });

  it("is answered with the same page when what was sent is no form", async () => {
    const answer = await app.request(
      new URL("/invites", env.ADMIN_ORIGIN).href,
      {
        method: "POST",
        headers: {
          "Content-Type": "multipart/form-data",
          Origin: new URL(env.ADMIN_ORIGIN).origin,
        },
        body: "no form",
      },
      { ...env, LIBRARY: new Library() } as unknown as Env,
    );
    expect(answer.status).toBe(401);
    const html = await answer.text();
    expect(html).toContain("<h1>Your session has ended</h1>");
    expect(html).not.toContain("What you typed");
  });

  it("has words for every field a person types in, on every page", async () => {
    const portal = await signedIn();
    const names = new Set<string>();
    for (const path of [
      "/members",
      "/members/m2",
      "/fair-use",
      "/invites",
      "/requests",
      "/data-requests",
      "/sign-up",
      "/iphone-app",
      "/app-review",
      "/shared-work",
      "/stores",
      "/feeds/feed-1",
      "/models",
      "/audit",
    ]) {
      // A form that only asks (find, narrow) changes nothing, so nothing typed there is lost.
      const html = (await (await portal.get(path)).text()).replaceAll(
        /<form method="get"[\s\S]*?<\/form>/g,
        "",
      );
      for (const [field] of html.matchAll(/<(?:input|textarea)\b[^>]*>/g)) {
        if (/type="(hidden|checkbox)"/.test(field)) continue;
        names.add(/name="([^"]+)"/.exec(field)?.[1] ?? field);
      }
    }
    expect(names.size).toBeGreaterThan(20);
    expect([...names].filter((name) => !FIELD_WORDS[name])).toEqual([]);
  });
});

describe("a page for an error, or for an address with no page", () => {
  const isPage = (html: string, title: string) => {
    expect(html).toContain('<html lang="en">');
    expect(html).toContain(`<title>${title} · Admin portal`);
    expect(html).toContain(`<h1>${title}</h1>`);
    expect(html).toContain('href="/"');
  };

  it("does not promise that nothing was changed, when a change went through first", async () => {
    const portal = await signedIn();
    const change = portal.library.changeMember.bind(portal.library);
    portal.library.changeMember = async (...args) => {
      await change(...args);
      throw new Error("the answer was lost");
    };
    const answer = await portal.post("/members/m2/pause");
    expect(answer.status).toBe(500);
    expect(portal.library.membersList[1]?.state).toBe("paused");
    const html = await answer.text();
    isPage(html, "Something went wrong");
    expect(html).toContain("may have been made");
    expect(html).not.toMatch(/nothing was changed/i);
    // With the menu, since there is a session.
    expect(html).toContain('aria-label="Admin portal"');
  });

  it("is a page without the menu when the session itself could not be read", async () => {
    const portal = await signedIn();
    portal.library.session = async () => {
      throw new Error("the service is away");
    };
    const answer = await portal.get("/members");
    expect(answer.status).toBe(500);
    const html = await answer.text();
    isPage(html, "Something went wrong");
    expect(html).not.toContain('aria-label="Admin portal"');
  });

  it("is a page for an address with none", async () => {
    const portal = await signedIn();
    for (const path of ["/no-such-page", "/members/nobody/remove"]) {
      const answer = await portal.get(path);
      expect(answer.status).toBe(404);
      isPage(await answer.text(), "Nothing here");
    }
  });
});
