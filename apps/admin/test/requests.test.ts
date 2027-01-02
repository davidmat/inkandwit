/** Invitations, requests, reports and data requests: part 3 of the portal's review (#756 to #759). */
import type { Invite } from "@library/schema";
import { describe, expect, it } from "vitest";
import { signedIn } from "./portal";

const DAY = 86_400_000;

const invite = (id: string, over: Partial<Invite> = {}): Invite => ({
  id,
  note: null,
  email: `${id}@example.test`,
  sent: true,
  invitedBy: "Owner",
  invitedById: "owner",
  createdAt: 1,
  expiresAt: Date.now() + DAY,
  usedAt: null,
  usedBy: null,
  usedById: null,
  revoked: false,
  ...over,
});

describe("inviting a group (#756)", () => {
  it("says what became of each address, and keeps those to correct in the form", async () => {
    const portal = await signedIn();
    const answer = await portal.post("/invites", {
      email: "Ada <ada@example.test>, grace@example.test\r\nlin@example.test;nobody\r\n\r\n",
      note: "the group",
    });
    expect(answer.status).toBe(200);
    expect(portal.library.calls.filter(([name]) => name === "createInvites")).toEqual([
      [
        "createInvites",
        {
          addresses: ["ada@example.test", "grace@example.test", "lin@example.test", "nobody"],
          note: "the group",
        },
      ],
    ]);
    const html = await answer.text();
    expect(html).toContain("2 invites were made, and 2 were not.");
    expect(html).toContain("<strong>ada@example.test</strong>: Sent");
    expect(html).toContain("<strong>grace@example.test</strong>: Not invited: it already has");
    expect(html).toContain("<strong>nobody</strong>: Not invited: this is not an e-mail address.");
    expect(html).toContain(">nobody</textarea>");
    expect(html).not.toContain("#invite=");
  });

  it("shows each link of a message that was not taken, this once", async () => {
    const portal = await signedIn();
    portal.library.mail = false;
    const html = await (
      await portal.post("/invites", { email: "ada@example.test\nlin@example.test" })
    ).text();
    expect(html.match(/register#invite=secret-inv-\d+/g)).toHaveLength(2);
    expect(await (await portal.get("/invites")).text()).not.toContain("#invite=");
  });

  it("offers to send an open invite with an address again", async () => {
    const portal = await signedIn();
    portal.library.inviteList.push(
      invite("bare", { email: null }),
      invite("late", { expiresAt: 2 }),
    );
    const html = await (await portal.get("/invites")).text();
    expect(html.match(/action="\/invites\/[^"]*\/resend"/g)).toEqual([
      'action="/invites/inv-open/resend"',
    ]);
    portal.library.mail = false;
    const away = await portal.post("/invites/inv-open/resend");
    expect(away.status).toBe(503);
    expect(await away.text()).toContain("The message could not be sent just now.");
    expect((await portal.post("/invites/inv-used/resend")).status).toBe(404);
  });

  it("reaches every invite, and keeps the state while paging", async () => {
    const portal = await signedIn();
    portal.library.inviteList = [
      ...Array.from({ length: 201 }, (_, i) => invite(`open-${i}`)),
      invite("gone", { revoked: true }),
    ];
    const first = await (await portal.get("/invites?state=open")).text();
    expect(first).toContain("201 invites, 1 to 100 here.");
    expect(first).toContain('<option value="open" selected="">');
    expect(first).toContain('href="/invites?state=open&amp;from=100"');
    const last = await (await portal.get("/invites?state=open&from=200")).text();
    expect(last).toContain("open-200@example.test");
    expect(last).toContain('<a href="/invites?state=open">The newest invites</a>');
    expect(last).not.toContain("The next invites");
    expect(await (await portal.get("/invites?state=withdrawn")).text()).toContain("1 invite.");
    expect(await (await portal.get("/invites?state=used")).text()).toContain(
      "No invite is in this state.",
    );
    // Anything else is the whole list.
    expect(await (await portal.get("/invites?state=x&from=-1")).text()).toContain("202 invites,");
  });
});

describe("answering requests (#757)", () => {
  const ticks = (ids: string[]) => ids.map((id) => `id=${id}`).join("&");

  it("asks once more before one is declined, and deletes nothing until then", async () => {
    const portal = await signedIn();
    const asked = await portal.get("/requests/decline?id=req-1");
    expect(asked.status).toBe(200);
    const html = await asked.text();
    expect(html).toContain("<h1>Decline this request?</h1>");
    expect(html).toContain("<strong>ada@example.test</strong>");
    expect(html).not.toContain("m2@example.test");
    expect(portal.library.requestList).toHaveLength(2);
    expect(portal.library.calls.some(([name]) => String(name).startsWith("decline"))).toBe(false);
    // The address that deleted at one press is gone.
    expect((await portal.post("/requests/req-1/decline")).status).toBe(404);
    expect(portal.library.requestList).toHaveLength(2);
    expect((await portal.get("/requests/decline?id=no-more")).status).toBe(404);
    expect(await (await portal.get("/requests/decline")).text()).toContain("Tick the requests");
  });

  it("answers the ticked ones together", async () => {
    const portal = await signedIn();
    const html = await (await portal.get("/requests")).text();
    expect(html.match(/type="checkbox" name="id"/g)).toHaveLength(2);
    expect(html).toContain("Approve the ticked ones");
    const both = await (await portal.get(`/requests/decline?${ticks(["req-1", "req-2"])}`)).text();
    expect(both).toContain("Decline 2 requests");

    const approved = await portal.send("/requests/approve", ticks(["req-1", "req-2", "gone"]));
    expect(approved.status).toBe(200);
    const shown = await approved.text();
    expect(shown).toContain("1 request was gone already.");
    expect(shown).toContain("<strong>ada@example.test</strong>: Sent");
    expect((await portal.send("/requests/approve", "")).status).toBe(400);
  });

  it("declines the ticked ones and says how many", async () => {
    const portal = await signedIn();
    const done = await portal.send("/requests/decline", ticks(["req-1", "req-2"]));
    expect(done.headers.get("Location")).toBe("/requests?done=requests-declined&n=2");
    expect(portal.library.requestList).toEqual([]);
    expect((await portal.send("/requests/decline", "id=req-1")).status).toBe(404);
  });
});

describe("answering a data request (#759)", () => {
  it("reads the answer back before it is sent, and lets it be changed", async () => {
    const portal = await signedIn();
    const path = "/data-requests/data-1/answer";
    const answer = "It is <gone>.\r\n\r\nAll of it.";
    const first = await portal.post(path, { answer });
    expect(first.status).toBe(200);
    const html = await first.text();
    expect(html).toContain("<h1>Send this answer?</h1>");
    expect(html).toContain('<p class="shared-note">It is &lt;gone&gt;.\n\nAll of it.</p>');
    expect(portal.library.calls.some(([name]) => name === "answerDataRequest")).toBe(false);

    const back = await (await portal.post(path, { answer, step: "change" })).text();
    expect(back).toMatch(/<textarea id="answer-data-1"[^>]*>It is &lt;gone&gt;\.\n\nAll of it\./);
    expect(back).not.toContain('role="alert"');

    expect((await portal.post(path, { answer, step: "send" })).status).toBe(303);
    expect(portal.library.calls.at(-1)).toEqual([
      "answerDataRequest",
      "data-1",
      "It is <gone>.\n\nAll of it.",
    ]);
    expect((await portal.post(path, { answer })).status).toBe(404);
  });

  it("shows the days left, the soonest first, and marks the last week", async () => {
    const portal = await signedIn();
    const [late, , ...rest] = portal.library.dataRequestList;
    const due = (id: string, days: number) =>
      ({ ...late, id, overdue: false, dueAt: Date.now() + days * DAY - 1000 }) as NonNullable<
        typeof late
      >;
    portal.library.dataRequestList = [due("far", 20), due("near", 7), due("last", 1), ...rest];
    const html = await (await portal.get("/data-requests")).text();
    expect(html).toContain('<span class="muted">20 days left</span>');
    expect(html).toContain('<span class="chip">7 days left</span>');
    expect(html).toContain('<span class="chip">1 day left</span>');
    const at = ["last", "near", "far"].map((id) => html.indexOf(`id="request-${id}"`));
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });
});

describe("answering a shared page (#758)", () => {
  it("ends the share with one of four answers and words of one's own", async () => {
    const portal = await signedIn();
    const html = await (await portal.get("/reports/rep-2")).text();
    expect(html.match(/type="radio" name="what"/g)).toHaveLength(4);
    const done = await portal.post("/reports/rep-2/answer", {
      what: "fixed",
      words: "a\r\nb",
      sure: "1",
    });
    expect(done.headers.get("Location")).toBe("/reports?done=report-answered");
    expect(portal.library.calls.at(-1)).toEqual([
      "answerReport",
      "rep-2",
      { answer: "fixed", words: "a\nb" },
    ]);
    expect((await portal.get("/reports/rep-2")).status).toBe(404);
    expect(await (await portal.get("/")).text()).toContain("<b>1</b>page is shared by its member");
  });

  it("keeps what was written when the answer is not taken, and reads the page no second time", async () => {
    const portal = await signedIn();
    const none = await portal.post("/reports/rep-2/answer", {
      words: "Long <b>words</b>",
      sure: "1",
    });
    expect(none.status).toBe(400);
    expect(await none.text()).toContain("Long &lt;b&gt;words&lt;/b&gt;</textarea>");
    const gone = await portal.post("/reports/gone/answer", {
      what: "site",
      words: "Mine",
      sure: "1",
    });
    expect(gone.status).toBe(404);
    expect(await gone.text()).toContain("Mine</textarea>");
    expect(portal.library.calls.some(([name]) => name === "report")).toBe(false);
  });
});

describe("a message to every member (#760)", () => {
  it("is read over, can be changed, and goes only when it is sent", async () => {
    const portal = await signedIn();
    const message = { title: "Away <today>", words: "For an hour.\r\nSorry." };
    const over = await (await portal.post("/messages", message)).text();
    expect(over).toContain("<h1>Send this message?</h1>");
    expect(over).toContain("<h2>Away &lt;today&gt;</h2>");
    expect(over).toContain(`Send it to ${portal.library.membersList.length} accounts`);
    const sent = () => portal.library.calls.filter(([name]) => name === "announce");
    expect(sent()).toEqual([]);

    const back = await (await portal.post("/messages", { ...message, step: "change" })).text();
    expect(back).toContain('value="Away &lt;today&gt;"');
    expect(back).toContain("For an hour.\nSorry.</textarea>");
    expect(sent()).toEqual([]);

    expect((await portal.post("/messages", { ...message, step: "send" })).status).toBe(303);
    expect(sent()).toEqual([
      ["announce", { title: "Away <today>", words: "For an hour.\nSorry." }],
    ]);
    // Another waits a day, and what was typed for it stays.
    const second = await portal.post("/messages", message);
    expect(second.status).toBe(409);
    const html = await second.text();
    expect(html).toContain("One went in the last day.");
    expect(html).toContain("Sorry.</textarea>");
    expect(sent()).toHaveLength(1);
  });

  it("can be taken back once", async () => {
    const portal = await signedIn();
    const html = await (await portal.get("/messages")).text();
    expect(html).toContain("Away on &lt;b&gt;Sunday&lt;/b&gt;");
    await portal.post("/messages/msg-1/withdraw");
    expect(await (await portal.get("/messages")).text()).toContain("Its words are gone.");
    expect((await portal.post("/messages/msg-1/withdraw")).status).toBe(404);
  });
});
