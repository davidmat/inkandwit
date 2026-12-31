/**
 * Who comes back (decision 1280): each member's store says once what its member did in each week
 * since joining, and the register keeps sums. The test files share one database, so each test has
 * a month of its own, long before anything another file writes.
 */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { auditRecord } from "../src/admin-audit";
import { countGone, groups, PAGE_OPENED, tellGroup } from "../src/groups";
import { libraryOf } from "../src/store/remote";
import { newId } from "../src/util";
import { call, createUser, testEnv } from "./helpers";
import { moveToStore } from "./store-copy";

const DAY = 86_400_000;
const WEEK = 7 * DAY;

/** A member who joined at `at`, with a library in a store of its own. */
async function memberAt(at: number) {
  const user = await createUser("Gil");
  await env.DB.prepare("UPDATE users SET created_at = ? WHERE id = ?").bind(at, user.id).run();
  await moveToStore(user.id);
  await env.DB.prepare("UPDATE users SET store = 'own' WHERE id = ?").bind(user.id).run();
  return { ...user, library: libraryOf(testEnv, user.id, "own") };
}
type Member = Awaited<ReturnType<typeof memberAt>>;

const did = (member: Member, kind: string, at: number) =>
  member.library
    .prepare(
      "INSERT INTO events (id, user_id, kind, target_type, target_id, created_at) VALUES (?, ?, ?, 'item', 'x', ?)",
    )
    .bind(newId(), member.id, kind, at)
    .run();
const asked = (member: Member, at: number) =>
  member.library
    .prepare(
      "INSERT INTO chat_messages (id, user_id, author, body, created_at, updated_at) VALUES (?, ?, 'owner', 'quokka?', ?, 0)",
    )
    .bind(newId(), member.id, at)
    .run();
const sums = async (month: number) =>
  Object.fromEntries(
    (
      await env.DB.prepare("SELECT metric, value FROM stat_groups WHERE month = ? ORDER BY metric")
        .bind(month)
        .all<{ metric: string; value: number }>()
    ).results.map(({ metric, value }) => [metric, value]),
  );

describe("who comes back", () => {
  it("counts a member once for each week and each first, and only what is new later", async () => {
    const month = Date.UTC(2021, 0, 1);
    const joined = month + 3 * DAY;
    const gil = await memberAt(joined);
    await did(gil, "saved", joined + DAY);
    await did(gil, "opened", joined + 2 * DAY);
    await asked(gil, joined + WEEK + DAY);
    // Not the member's doing.
    await did(gil, "resurfaced", joined + 2 * WEEK + DAY);

    const at = joined + 2 * WEEK + 2 * DAY;
    const told = await tellGroup(gil.library, gil.id, undefined, at);
    const first = {
      "first.question": 1,
      "week.0.active": 1,
      "week.1.active": 1,
      "week.1.librarian": 1,
    };
    expect(await sums(month)).toEqual(first);
    expect(await tellGroup(gil.library, gil.id, told, at)).toEqual(told);
    expect(await sums(month)).toEqual(first);

    // The last days of a week are told by the look after it, though the week was told before.
    await did(gil, PAGE_OPENED, joined + 3 * WEEK - DAY);
    await tellGroup(gil.library, gil.id, told, joined + 3 * WEEK + DAY);
    expect(await sums(month)).toEqual({
      ...first,
      "week.2.active": 1,
      "week.2.encyclopedia": 1,
    });
  });

  it("tells the weeks it missed once it looks again", async () => {
    const month = Date.UTC(2017, 0, 1);
    const joined = month + DAY;
    const gil = await memberAt(joined);
    await did(gil, "saved", joined + DAY);
    const told = await tellGroup(gil.library, gil.id, undefined, joined + 2 * DAY);
    // No look ended well for five weeks, in which the member came three times.
    await did(gil, "opened", joined + 6 * DAY);
    await did(gil, "opened", joined + WEEK + DAY);
    await did(gil, "opened", joined + 2 * WEEK + DAY);
    await tellGroup(gil.library, gil.id, told, joined + 5 * WEEK);
    expect(await sums(month)).toEqual({
      "week.0.active": 1,
      "week.1.active": 1,
      "week.2.active": 1,
    });
  });

  it("shows no more than there are when a store said a thing twice", async () => {
    const month = Date.UTC(2016, 0, 1);
    for (let n = 0; n < 5; n++) {
      const member = await memberAt(month + DAY);
      await did(member, "saved", month + 2 * DAY);
      // Said, and not noted: the next look says it again.
      await tellGroup(member.library, member.id, undefined, month + 3 * DAY);
      await tellGroup(member.library, member.id, undefined, month + 3 * DAY);
    }
    expect(await sums(month)).toEqual({ "week.0.active": 10 });
    const { months } = await groups(env.DB, month + 3 * DAY);
    expect(months[0]?.weeks[0]).toMatchObject({ members: 5, active: 5 });
  });

  it("counts who joined and was deleted in the same month in its first week", async () => {
    // The shortest there is: closed the day the month began, deleted thirty days later.
    const month = Date.UTC(2014, 0, 1);
    for (let n = 0; n < 4; n++) await memberAt(month);
    await countGone(env.DB, month);
    const { months } = await groups(env.DB, month + 30 * DAY);
    expect(months[0]).toMatchObject({ members: 5, gone: 1 });
    expect(months[0]?.weeks[0]?.members).toBe(5);
  });

  it("lets nobody work out a small month from the total", async () => {
    const month = Date.UTC(2013, 0, 1);
    const next = Date.UTC(2013, 1, 1);
    const at = next + 20 * DAY;
    for (let n = 0; n < 5; n++) await memberAt(month + DAY);
    for (let n = 0; n < 3; n++) await memberAt(next + DAY);
    const few = await groups(env.DB, at);
    expect(few.hidden).toBe(1);
    expect(few.everyone).toEqual({ ...few.months[0], month: 0 });
    // Two small months that hold six together say nothing about either.
    for (let n = 0; n < 3; n++) await memberAt(Date.UTC(2012, 11, 2));
    const more = await groups(env.DB, at);
    expect(more).toMatchObject({ hidden: 2, everyone: { members: 11 } });
    expect(more.months).toHaveLength(1);
  });

  it("says how many are not counted, their library being in no store of its own", async () => {
    const month = Date.UTC(2015, 0, 1);
    const user = await createUser("Ivy");
    await env.DB.prepare("UPDATE users SET created_at = ? WHERE id = ?")
      .bind(month + DAY, user.id)
      .run();
    const before = (await groups(env.DB, month + 2 * DAY)).elsewhere;
    await env.DB.prepare("UPDATE users SET created_at = ? WHERE id = ?").bind(1, user.id).run();
    expect(before - (await groups(env.DB, month + 2 * DAY)).elsewhere).toBe(1);
  });

  it("leaves the admin out", async () => {
    const month = Date.UTC(2019, 1, 1);
    const admin = await memberAt(month + DAY);
    await did(admin, "saved", month + 2 * DAY);
    await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(admin.id).run();
    try {
      await tellGroup(admin.library, admin.id, undefined, month + 3 * DAY);
      expect(await sums(month)).toEqual({});
      expect((await groups(env.DB, month + 3 * DAY)).hidden).toBe(0);
    } finally {
      await env.DB.prepare("UPDATE users SET admin = 0, store = 'shared' WHERE id = ?")
        .bind(admin.id)
        .run();
    }
  });

  it("leaves the App Store's reviewer out, also once the way in is closed", async () => {
    const month = Date.UTC(2018, 1, 1);
    const reviewer = await memberAt(month + DAY);
    await did(reviewer, "saved", month + 2 * DAY);
    const actor = { id: reviewer.id, name: "Ada", via: "portal" as const };
    await auditRecord(env.DB, actor, "review.open", reviewer.id).run();
    await tellGroup(reviewer.library, reviewer.id, undefined, month + 3 * DAY);
    expect(await sums(month)).toEqual({});
    expect((await groups(env.DB, month + 3 * DAY)).hidden).toBe(0);
  });

  it("keeps who stopped coming and who left in the group, and shows no small one", async () => {
    // Far from the months above, which would be in the same six.
    const month = Date.UTC(2022, 2, 1);
    const at = month + 31 * DAY + 2 * WEEK + DAY;
    const members: Member[] = [];
    for (let n = 0; n < 4; n++) members.push(await memberAt(month + n * DAY));
    for (const member of members.slice(0, 2)) {
      const joined = month + members.indexOf(member) * DAY;
      await did(member, "saved", joined + DAY);
      await tellGroup(member.library, member.id, undefined, at);
    }
    expect(await groups(env.DB, at)).toMatchObject({ everyone: null, months: [], hidden: 1 });

    await countGone(env.DB, month + 5 * DAY);
    const { everyone, months, hidden } = await groups(env.DB, at);
    expect(hidden).toBe(0);
    expect(months).toHaveLength(1);
    expect(months[0]).toMatchObject({ month, members: 5, gone: 1 });
    expect(months[0]?.weeks[0]).toEqual({
      members: 5,
      ended: true,
      active: 2,
      librarian: 0,
      encyclopedia: 0,
    });
    // The one who left counts from the month's end, so the third week goes on for that one.
    expect(months[0]?.weeks[2]).toMatchObject({ members: 5, ended: false, active: 0 });
    expect(months[0]?.weeks[3]).toMatchObject({ members: 4, ended: false });
    expect(everyone?.weeks).toEqual(months[0]?.weeks);
  });

  it("says what a member costs, without the admin's own use", async () => {
    const month = Date.UTC(2023, 4, 1);
    const user = await createUser("Hal");
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET seen_at = ? WHERE id = ?").bind(month + DAY, user.id),
      env.DB.prepare(
        "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'enrich', 'normal', 1, 1, 500, ?)",
      ).bind(newId(), user.id, month + DAY),
      env.DB.prepare(
        "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'enrich', 'normal', 1, 1, 900, ?)",
      ).bind(newId(), user.id, month - DAY),
    ]);
    // Other files' members were seen later than this, so only what this one adds is held here.
    const before = (await groups(env.DB, month + 2 * DAY)).cost;
    await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(user.id).run();
    try {
      const without = (await groups(env.DB, month + 2 * DAY)).cost;
      expect(before.members - without.members).toBe(1);
      expect(before.microEur - without.microEur).toBe(500);
    } finally {
      await env.DB.prepare("UPDATE users SET admin = 0 WHERE id = ?").bind(user.id).run();
    }
  });

  it("records an opened page once a day, and only one that is there", async () => {
    const user = await createUser("Ivy");
    const page = newId();
    await env.DB.prepare(
      "INSERT INTO pages (id, user_id, kind, title, created_at, updated_at) VALUES (?, ?, 'concept', 'Quokkas', 1, 1)",
    )
      .bind(page, user.id)
      .run();
    const open = async (id: string) =>
      (await call(`/pages/${id}/opened`, { method: "POST", cookie: user.cookie })).status;
    expect([await open(page), await open(page), await open(newId())]).toEqual([204, 204, 404]);
    const { results } = await env.DB.prepare(
      "SELECT kind, target_type, target_id FROM events WHERE user_id = ?",
    )
      .bind(user.id)
      .all();
    expect(results).toEqual([{ kind: PAGE_OPENED, target_type: "page", target_id: page }]);
  });
});
