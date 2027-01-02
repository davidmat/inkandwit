/**
 * Part 2 of the portal's review (#737): finding an account (#751), one account's page (#752),
 * who is held back and settings that stop everyone (#753), and the audit log narrowed (#755).
 */
import { describe, expect, it } from "vitest";
import { changeLines } from "../src/changes";
import { signedIn } from "./portal";

const DAY = 86_400_000;

async function portal() {
  const made = await signedIn();
  return {
    ...made,
    called: (name: string) => made.library.calls.filter((call) => call[0] === name),
    page: async (path: string) => (await made.get(path)).text(),
  };
}

describe("finding an account (#751)", () => {
  it("asks for what the address says, and keeps the choice on every page and form", async () => {
    const { library, called, page, post } = await portal();
    library.membersPage = 1;
    for (const n of [3, 4])
      library.membersList.push({
        ...(library.membersList[1] as (typeof library.membersList)[number]),
        id: `m${n}`,
        name: `Grace ${n}`,
        email: `grace${n}@example.test`,
      });
    const html = await page("/members?find=gra&state=unconfirmed&sort=name&from=1");
    expect(called("members")).toEqual([
      ["members", 1, { text: "gra", state: "unconfirmed", sort: "name" }],
    ]);
    expect(html).toContain("2 of 4 accounts, 2 to 2 here.");
    expect(html).toContain('name="find" maxlength="254" autocomplete="off" value="gra"');
    expect(html).toMatch(/<option value="unconfirmed" selected/);
    expect(html).toMatch(/<option value="name" selected/);
    const kept = "/members?find=gra&state=unconfirmed&sort=name";
    expect(html).toContain(`href="${kept.replaceAll("&", "&amp;")}">The first accounts`);
    expect(html).toMatch(
      /action="\/members\/m4\/pause"><input type="hidden" name="find" value="gra"/,
    );
    const paused = await post("/members/m4/pause", {
      find: "gra",
      state: "unconfirmed",
      sort: "name",
      from: "1",
    });
    expect(paused.headers.get("Location")).toBe(`${kept}&from=1&done=paused#member-m4`);
  });

  it("says when nobody matches, and reads anything else as the whole list", async () => {
    const { called, page } = await portal();
    expect(await page("/members?find=nobody")).toContain("None of 2 accounts.");
    await page("/members?state=asleep&sort=height&from=-2");
    expect(called("members").at(-1)).toEqual([
      "members",
      0,
      { text: "", state: "everyone", sort: "joined" },
    ]);
  });
});

describe("one account's page (#752)", () => {
  it("shows what the portal knows of it, and links to what is open", async () => {
    const { library, page } = await portal();
    library.log.push({
      id: "a2",
      at: Date.UTC(2026, 11, 20),
      adminId: "owner",
      adminName: "Owner",
      via: "portal",
      action: "member.allowance",
      subject: "m2",
      before: { eur: 5 },
      after: { eur: 10 },
    });
    const html = await page("/members/m2");
    expect(html).toContain("<h1>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</h1>");
    expect(html).toContain("m2@example.test");
    expect(html).toContain('invited by <a href="/members/owner">Owner</a>');
    expect(html).toContain("€10.25 of €10.00");
    expect(html).toContain("Work on request waits");
    expect(html).toContain("In the shared database");
    expect(html).toContain('href="/data-requests#request-data-1"');
    expect(html).not.toContain("request-data-3");
    expect(html).toContain('href="/reports/rep-1"');
    expect(html).toContain("Allowance, in euros: from 5 to 10");
    expect(html).toContain('href="/audit?subject=m2"');
    // What its member wrote is read where it was sent, not here.
    expect(html).not.toContain("what the logs hold");
    expect(html).not.toContain("It never opens");
  });

  it("is a page that says so for an id that is none", async () => {
    const { get } = await portal();
    const answer = await get("/members/nobody");
    expect(answer.status).toBe(404);
    expect(await answer.text()).toContain("<h1>No such account</h1>");
  });

  it("makes each change and comes back to itself, taken or refused", async () => {
    const { library, get, post } = await portal();
    const on = { on: "account" };
    const at = (answer: Response) => answer.headers.get("Location");
    expect(at(await post("/members/m2/pause", on))).toBe("/members/m2?done=paused");
    const again = await post("/members/m2/pause", on);
    expect(again.status).toBe(409);
    expect(await again.text()).toContain('aria-labelledby="account"');
    expect(at(await post("/members/m2/invites", { ...on, left: "4" }))).toBe(
      "/members/m2?done=invitations-set",
    );
    const many = await post("/members/m2/invites", { ...on, left: "777" });
    expect(many.status).toBe(400);
    expect(await many.text()).toContain('value="777"');
    expect(at(await post("/fair-use/m2/allowance", { ...on, eur: "12" }))).toBe(
      "/members/m2?done=allowance-set",
    );
    const dear = await post("/fair-use/m2/allowance", { ...on, eur: "4321" });
    expect(dear.status).toBe(400);
    expect(await dear.text()).toContain('value="4321"');
    // The removal's own step goes back here too.
    const step = await (await get("/members/m2/remove?on=account")).text();
    expect(step).toContain('name="on" value="account"');
    expect(step).toContain('href="/members/m2">Keep the account');
    expect(at(await post("/members/m2/remove", on))).toBe("/members/m2?done=removed");
    // An account that went meanwhile leaves what was typed to copy.
    library.membersList = library.membersList.filter((m) => m.id !== "m2");
    const gone = await post("/fair-use/m2/allowance", { ...on, eur: "12" });
    expect(gone.status).toBe(404);
    expect(await gone.text()).toMatch(/<textarea[^>]*>12<\/textarea>/);
  });

  it("is where every name of a member leads", async () => {
    const { page } = await portal();
    for (const path of ["/members", "/fair-use", "/reports", "/reports/rep-1", "/data-requests"])
      expect(await page(path), path).toContain('<a href="/members/m2">');
    for (const path of ["/", "/audit", "/invites"])
      expect(await page(path), path).toContain('<a href="/members/owner">');
  });
});

describe("fair use (#753)", () => {
  const AS_IT_IS = {
    newMemberAllowanceEur: "10",
    ceilingEur: "150",
    dailySaves: "300",
    dailyXPosts: "200",
    storageGb: "10",
  };

  it("lists who is held back first, and alone when asked", async () => {
    const { called, page, post } = await portal();
    const html = await page("/fair-use");
    expect(html.indexOf('id="member-m2"')).toBeLessThan(html.indexOf('id="member-owner"'));
    expect(html).toContain("Something waits for 1 account now.");
    expect(html).toContain('<a class="alone" href="/fair-use?held=1">');
    const held = await page("/fair-use?held=1");
    expect(called("fairUse").at(-1)).toEqual(["fairUse", 0, true]);
    expect(held).not.toContain('id="member-owner"');
    const set = await post("/fair-use/m2/allowance", { eur: "10", held: "1" });
    expect(set.headers.get("Location")).toBe("/fair-use?held=1&done=allowance-set#member-m2");
  });

  it("says at the top, as Health does, that the ceiling is reached", async () => {
    const { library, page } = await portal();
    expect(await page("/fair-use")).not.toContain('class="notice"');
    library.fairUseSettings.ceilingEur = 20;
    const html = await page("/fair-use");
    expect(html).toMatch(/<\/header><section class="notice" aria-label="Wrong now">/);
  });

  for (const [setting, value, says] of [
    ["ceilingEur", "0", "is not above the €22.65 already spent"],
    ["ceilingEur", "22.65", "is not above the €22.65 already spent"],
    ["dailySaves", "0", "nobody can save anything new"],
    ["storageGb", "0", "no account has room"],
  ] as const)
    it(`asks once more before ${setting} becomes ${value}`, async () => {
      const { called, post } = await portal();
      const form = { ...AS_IT_IS, dailyXPosts: "7", [setting]: value };
      const asked = await post("/fair-use", form);
      expect(asked.status).toBe(200);
      const html = await asked.text();
      expect(html).toContain(says);
      expect(html).toContain("Nothing is saved yet.");
      expect(called("setFairUse")).toEqual([]);
      // The step's own form holds everything that was typed.
      const fields = Object.fromEntries(
        [...html.matchAll(/type="hidden" name="(\w+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]),
      );
      expect(fields).toEqual({ ...form, sure: setting });
      // An answer to another question is none to this one.
      expect((await post("/fair-use", { ...form, sure: "dailyXPosts" })).status).toBe(200);
      expect((await post("/fair-use", fields)).status).toBe(303);
      expect(called("setFairUse")).toHaveLength(1);
      // As it is now, saving it again stops nothing new.
      expect((await post("/fair-use", form)).status).toBe(303);
    });

  it("asks nothing for settings that stop nothing", async () => {
    const { post } = await portal();
    expect((await post("/fair-use", { ...AS_IT_IS, dailyXPosts: "0" })).status).toBe(303);
  });
});

describe("the audit log (#755)", () => {
  it("is narrowed by what, who, whom and when, and Older keeps it", async () => {
    const { called, page } = await portal();
    const html = await page(
      "/audit?action=model.set&admin=owner&subject=summarise&from=2026-12-19&to=2026-12-19",
    );
    const from = Date.UTC(2026, 11, 19);
    expect(called("audit")).toEqual([
      [
        "audit",
        undefined,
        { action: "model.set", admin: "owner", subject: "summarise", from, to: from + DAY },
      ],
    ]);
    expect(html).toMatch(/<option value="model.set" selected/);
    expect(html).toMatch(/<option value="owner" selected/);
    expect(html).toContain(
      'href="/audit?action=model.set&amp;admin=owner&amp;subject=summarise&amp;from=2026-12-19&amp;to=2026-12-19&amp;before=41"',
    );
    // What is written by hand goes into the whole log.
    expect(html).not.toContain("/audit/outside");
    await page("/audit?action=&admin=&subject=+&from=yesterday&to=2026-13-40");
    expect(called("audit").at(-1)).toEqual(["audit", undefined, {}]);
  });

  it("names an account as it is called now, and says when it is gone", async () => {
    const { library, page } = await portal();
    const record = {
      at: Date.UTC(2026, 11, 20),
      adminId: "owner",
      adminName: "Owner",
      via: "portal" as const,
      action: "member.pause",
      before: { state: "open" },
      after: { state: "paused" },
    };
    library.log.push(
      { ...record, id: "a2", subject: "m2" },
      { ...record, id: "a3", subject: "m-gone" },
    );
    const html = await page("/audit");
    expect(html).toContain('<td data-label="On"><a href="/members/m2">&lt;script&gt;');
    expect(html).toContain("An account that was deleted");
    expect(html).not.toContain("m-gone");
    expect(html).toContain("Account: from open to paused");
    // The record as it is stored is behind the words.
    expect(html).toContain("{&quot;state&quot;:&quot;paused&quot;}");
  });

  it("says a change in words: what differs, from what to what", () => {
    expect(changeLines({ ceilingEur: 150, dailySaves: 300 }, { ceilingEur: 200, dailySaves: 300 }))
      // Only what differs.
      .toEqual(["Ceiling for everyone, in euros a month: from 150 to 200"]);
    expect(
      changeLines(
        { kind: "chat", model: "a/one", price: { input: 1, output: 2 } },
        { kind: "chat", model: "a/two", price: { input: 1, output: 3 } },
      ),
    ).toEqual(["Model: from a/one to a/two", "Price out: from 2 to 3"]);
    expect(changeLines({ on: true }, { on: false })).toEqual(["On: from yes to no"]);
    expect(changeLines(null, { expiresAt: Date.UTC(2027, 0, 15) })).toEqual([
      "Runs out on: 2027-01-15",
    ]);
    expect(changeLines({ model: "a/one" }, null)).toEqual(["Model: from a/one to nothing"]);
    expect(changeLines(null, null)).toEqual([]);
  });
});
