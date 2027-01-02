/** A message from the admin to every member (#760, decision 1568). */
import { env } from "cloudflare:test";
import { ANNOUNCEMENT_DAYS, type AnnouncementState } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { actorOf } from "../src/admin-audit";
import { announce, listAnnouncements, withdrawAnnouncement } from "../src/announcements";
import { runJob } from "../src/jobs";
import { changeMember } from "../src/members";
import { randomToken, sha256Hex } from "../src/util";
import { call, createUser, testEnv } from "./helpers";
import { sentMail } from "./mail";

const DAY = 86_400_000;
const WORDS = { title: "Away on Sunday", words: "From ten to eleven.\nNothing is lost." };

const shown = async (member: { cookie: string }) =>
  ((await (await call("/announcement", { cookie: member.cookie })).json()) as AnnouncementState)
    .announcement;
const putAway = (member: { cookie: string }, id: string) =>
  call("/announcement/seen", {
    method: "PUT",
    cookie: member.cookie,
    body: JSON.stringify({ id }),
  });
const admin = async () => actorOf(env.DB, (await createUser("Owner")).id, "portal");
/** Members who joined before anything below was sent. */
const joined = async (name: string) => {
  const member = await createUser(name);
  await env.DB.prepare("UPDATE users SET created_at = 1 WHERE id = ?").bind(member.id).run();
  return member;
};

// The messages are everyone's, and the test files share one database.
beforeEach(async () => {
  await env.DB.prepare("DELETE FROM announcements").run();
});

describe("a message to every member", () => {
  it("reaches every account once, a paused one when it is back, and is in no log", async () => {
    const [ada, grace, lin] = [await joined("Ada"), await joined("Grace"), await joined("Lin")];
    const actor = await admin();
    const paused = await changeMember(env.DB, actor, "pause", lin.id);
    expect(paused).toMatchObject({ state: "paused" });
    const messages = sentMail.length;

    const sent = await announce(env.DB, actor, WORDS);
    if ("error" in sent) throw new Error(sent.error);
    const message = { id: sent.id, ...WORDS, createdAt: expect.any(Number) };
    expect(await shown(ada)).toEqual(message);
    expect(await shown(grace)).toEqual(message);
    expect((await call("/announcement", { cookie: lin.cookie })).status).toBe(401);

    // Put away by one member, it is still there for the other. Twice changes nothing.
    expect((await putAway(ada, sent.id)).status).toBe(200);
    expect((await putAway(ada, sent.id)).status).toBe(200);
    expect(await shown(ada)).toBeNull();
    expect(await shown(grace)).toEqual(message);

    await changeMember(env.DB, actor, "resume", lin.id);
    const back = { cookie: `__Host-session=${randomToken()}` };
    await env.DB.prepare(
      "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
    )
      .bind(await sha256Hex(back.cookie.split("=")[1] ?? ""), lin.id, 1, Date.now() + DAY)
      .run();
    expect(await shown(back)).toEqual(message);

    // Who joins later is not shown it, and nothing was e-mailed.
    const later = await createUser("Later");
    expect(await shown(later)).toBeNull();
    expect(sentMail).toHaveLength(messages);
    const { results } = await env.DB.prepare(
      "SELECT action, subject, after FROM admin_audit WHERE admin_id = ? AND action LIKE 'message.%'",
    )
      .bind(actor.id)
      .all<{ after: string }>();
    expect(results).toEqual([
      {
        action: "message.send",
        subject: sent.id,
        after: expect.stringMatching(/^\{"members":\d+\}$/),
      },
    ]);
  });

  it("goes once a day at most, and several are shown one at a time, the oldest first", async () => {
    const ada = await joined("Ada");
    const actor = await admin();
    const at = Date.now() - DAY;
    const first = await announce(env.DB, actor, { title: "One", words: "1" }, at - DAY);
    const refused = await announce(env.DB, actor, { title: "Two", words: "2" }, at - 1);
    expect(refused).toMatchObject({ status: 409 });
    expect((await listAnnouncements(env.DB, at - 1)).nextAt).toBe(at);
    const second = await announce(env.DB, actor, { title: "Two", words: "2" }, at);
    if ("error" in first || "error" in second) throw new Error("not sent");
    expect((await shown(ada))?.title).toBe("One");
    await putAway(ada, first.id);
    expect((await shown(ada))?.title).toBe("Two");
    // A late answer for the first does not bring the second back once it was put away.
    await putAway(ada, second.id);
    await putAway(ada, first.id);
    expect(await shown(ada)).toBeNull();
    const list = await listAnnouncements(env.DB);
    expect(list.sent.map((one) => one.title)).toEqual(["Two", "One"]);
    expect(list.nextAt).toBeNull();
    const { n } = (await env.DB.prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE admin_id = ?")
      .bind(actor.id)
      .first<{ n: number }>()) ?? { n: 0 };
    expect(n).toBe(2);
  });

  it("is refused without a title or words, or with too many", async () => {
    const actor = await admin();
    for (const input of [
      {},
      { title: " ", words: "x" },
      { title: "x", words: " " },
      { title: "x".repeat(81), words: "x" },
      { title: "x", words: "x".repeat(1001) },
    ])
      expect(await announce(env.DB, actor, input)).toMatchObject({ status: 400 });
  });

  it("can be taken back, which takes its words out and lets a corrected one go", async () => {
    const ada = await joined("Ada");
    const actor = await admin();
    const sent = await announce(env.DB, actor, WORDS);
    if ("error" in sent) throw new Error(sent.error);
    expect(await withdrawAnnouncement(env.DB, actor, sent.id)).toEqual({ ok: true });
    expect(await withdrawAnnouncement(env.DB, actor, sent.id)).toMatchObject({ status: 404 });
    expect(await shown(ada)).toBeNull();
    const { sent: list } = await listAnnouncements(env.DB);
    expect(list).toMatchObject([{ id: sent.id, title: "", words: "" }]);
    expect((await listAnnouncements(env.DB)).nextAt).toBeNull();
    expect(await announce(env.DB, actor, { ...WORDS, title: "Put right" })).toHaveProperty("id");
    expect((await shown(ada))?.title).toBe("Put right");
    expect(await announce(env.DB, actor, WORDS)).toMatchObject({ status: 409 });
  });

  it("is shown for ninety days, and then deleted", async () => {
    const ada = await joined("Ada");
    const actor = await admin();
    await announce(env.DB, actor, WORDS, Date.now() - ANNOUNCEMENT_DAYS * DAY - 1);
    expect(await shown(ada)).toBeNull();
    await runJob(testEnv, "retention", false);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM announcements").first()).toEqual({
      n: 0,
    });
  });
});
