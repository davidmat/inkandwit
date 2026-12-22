/**
 * Data requests (milestone 20, criterion 7; decision 966): asked in Membership, due in a month,
 * answered in the portal, read by their member alone.
 */
import { env } from "cloudflare:test";
import { DATA_REQUESTS_OPEN_MAX, type DataRequest, type DataRequestList } from "@library/schema";
import { describe, expect, it } from "vitest";
import {
  answerDataRequest,
  dueAt,
  listDataRequests,
  waitingDataRequests,
} from "../src/data-requests";
import { runRetention } from "../src/retention";
import { call, createUser, testEnv } from "./helpers";
import { mailTo } from "./mail";

const ask = (cookie: string, body: unknown) =>
  call("/membership/data-requests", { method: "POST", cookie, body: JSON.stringify(body) });
const mine = async (cookie: string) =>
  ((await (await call("/membership/data-requests", { cookie })).json()) as DataRequestList)
    .requests;

describe("a data request", () => {
  it("is due a month later, on the last day of a shorter month", () => {
    const due = (day: string) => new Date(dueAt(Date.parse(day))).toISOString();
    expect(due("2026-12-22T10:00:00Z")).toBe("2027-01-22T10:00:00.000Z");
    expect(due("2027-01-31T10:00:00Z")).toBe("2027-02-28T10:00:00.000Z");
    expect(due("2028-01-31T10:00:00Z")).toBe("2028-02-29T10:00:00.000Z");
  });

  it("is asked, answered once in the portal, and read by its member, who gets a message", async () => {
    const alice = await createUser("Alice");
    const bob = await createUser("Bob");
    const admin = await createUser("Admin");
    await env.DB.prepare("UPDATE users SET email = ?, email_verified_at = 1 WHERE id = ?")
      .bind("asks@example.test", alice.id)
      .run();
    const response = await ask(alice.cookie, {
      kind: "correction",
      words: " My name is in an old page. ",
    });
    expect(response.status).toBe(201);
    const asked = (await response.json()) as DataRequest;
    expect(asked).toMatchObject({
      kind: "correction",
      words: "My name is in an old page.",
      dueAt: dueAt(asked.createdAt),
      answer: null,
      answeredAt: null,
    });

    const listed = (await listDataRequests(env.DB)).find((r) => r.id === asked.id);
    expect(listed).toMatchObject({ member: { id: alice.id, name: "Alice" }, overdue: false });
    const late = (await listDataRequests(env.DB, asked.dueAt)).find((r) => r.id === asked.id);
    expect(late?.overdue).toBe(true);
    const before = await waitingDataRequests(env.DB, asked.dueAt);
    expect(before.overdue).toBeGreaterThanOrEqual(1);

    const actor = { id: admin.id, name: "Admin", via: "portal" as const };
    expect(await answerDataRequest(testEnv, actor, asked.id, "It is corrected.")).toEqual({
      ok: true,
    });
    expect(await answerDataRequest(testEnv, actor, asked.id, "Again.")).toMatchObject({
      status: 404,
    });
    expect((await waitingDataRequests(env.DB, asked.dueAt)).waiting).toBe(before.waiting - 1);
    expect(await mine(alice.cookie)).toMatchObject([
      { id: asked.id, answer: "It is corrected.", answeredAt: expect.any(Number) },
    ]);
    expect(await mine(bob.cookie)).toEqual([]);

    // The message and the audit log say that it was answered, and nothing of what was said.
    const message = mailTo("asks@example.test");
    expect(message?.subject).toBe("Your request about your data was answered");
    expect(`${message?.text}${message?.html}`).not.toMatch(/corrected|old page|correction/);
    const { results: log } = await env.DB.prepare(
      "SELECT action, subject, before, after FROM admin_audit WHERE admin_id = ?",
    )
      .bind(admin.id)
      .all();
    expect(log).toEqual([
      {
        action: "data.answer",
        subject: asked.id,
        before: null,
        after: JSON.stringify({ member: alice.id }),
      },
    ]);
  });

  it("says what it is about, unless it asks what is kept, and only so many wait", async () => {
    const { cookie } = await createUser("Asks a lot");
    expect((await ask(cookie, { kind: "erasure" })).status).toBe(400);
    expect((await ask(cookie, { kind: "gossip", words: "x" })).status).toBe(400);
    expect((await ask(cookie, { kind: "objection", words: "x".repeat(4001) })).status).toBe(400);
    const statuses = await Promise.all(
      Array.from({ length: DATA_REQUESTS_OPEN_MAX + 2 }, async () => {
        const response = await ask(cookie, { kind: "access" });
        return response.status;
      }),
    );
    expect(statuses.filter((status) => status === 201)).toHaveLength(DATA_REQUESTS_OPEN_MAX);
    expect(statuses.filter((status) => status === 409)).toHaveLength(2);
    expect(await mine(cookie)).toHaveLength(DATA_REQUESTS_OPEN_MAX);
  });

  it("is deleted a year after its answer, and never while it waits", async () => {
    const { id } = await createUser("Asked long ago");
    const old = Date.now() - 366 * 86_400_000;
    const row = (name: string, answered: number | null) =>
      env.DB.prepare(
        `INSERT INTO data_requests (id, user_id, kind, words, created_at, due_at, answer, answered_at)
         VALUES (?, ?, 'access', '', ?, ?, 'a', ?)`,
      ).bind(`${name}-${id}`, id, old, old, answered);
    await env.DB.batch([row("over", old), row("kept", Date.now()), row("waits", null)]);
    await runRetention(testEnv);
    const { results } = await env.DB.prepare(
      "SELECT id FROM data_requests WHERE user_id = ? ORDER BY id",
    )
      .bind(id)
      .all();
    expect(results).toEqual([{ id: `kept-${id}` }, { id: `waits-${id}` }]);
  });
});
