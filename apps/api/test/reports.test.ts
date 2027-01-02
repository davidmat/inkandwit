/**
 * Report a problem (milestone 19, criterion 19; decisions 763 and 847; docs/admin-portal.md): a
 * member shares one page with the admin for thirty days, the share is a line of their activity
 * log, and it ends by itself, by the member's hand or with the page. What the portal can read of
 * a shared page, and that it reads nothing else, is shown in `admin-service.test.ts`; that
 * another member's page cannot be shared, in `isolation.test.ts`.
 */

import { env, runInDurableObject } from "cloudflare:test";
import {
  type ActivityList,
  type ItemReport,
  type ItemReportState,
  REPORT_DAYS,
  REPORT_NOTE_MAX,
} from "@library/schema";
import { describe, expect, it } from "vitest";
import type { Actor } from "../src/admin-audit";
import { runJob } from "../src/jobs";
import { TryLater } from "../src/reasons";
import {
  answerReport,
  endExpiredReports,
  listReports,
  openReports,
  REPORT_ANSWER_MS,
  REPORT_MS,
  readReport,
  readReportCopy,
} from "../src/reports";
import { storeOf } from "../src/store/door";
import { libraryOf } from "../src/store/remote";
import { memberUpkeep } from "../src/store/upkeep";
import { newId } from "../src/util";
import {
  ARTICLE,
  call,
  createUser,
  drainQueue,
  noFetch,
  queued,
  settleBackground,
  testEnv,
} from "./helpers";
import { moveToStore } from "./store-copy";

type Member = { id: string; cookie: string };

/** A page the member saved from their browser, read and ready. */
async function savedPage(member: Member, html: string | null = ARTICLE): Promise<string> {
  queued.length = 0;
  const saved = await call("/items", {
    method: "POST",
    cookie: member.cookie,
    body: JSON.stringify({ url: `https://example.com/reported-${newId()}`, ...(html && { html }) }),
  });
  const { id } = (await saved.json()) as { id: string };
  await drainQueue();
  await settleBackground();
  return id;
}

const report = (member: Member, item: string, body: unknown = { note: "" }) =>
  call(`/items/${item}/report`, {
    method: "POST",
    cookie: member.cookie,
    body: JSON.stringify(body),
  });

const shared = async (response: Response) =>
  ((await response.json()) as { report: ItemReport | null }).report;

const current = async (member: Member, item: string) =>
  shared(await call(`/items/${item}/report`, { cookie: member.cookie }));

const state = async (member: Member, item: string) =>
  (await (
    await call(`/items/${item}/report`, { cookie: member.cookie })
  ).json()) as ItemReportState;

const stop = (member: Member, item: string) =>
  call(`/items/${item}/report`, { method: "DELETE", cookie: member.cookie });

/** The member's own lines of the activity log, newest first. */
async function ownLines(member: Member) {
  const response = await call("/activity?role=owner", { cookie: member.cookie });
  return ((await response.json()) as ActivityList).activities;
}

/** The member's pages among those the portal lists: other tests' members share theirs. */
const listed = async (member: Member, at = Date.now()) =>
  (await listReports(testEnv, at)).filter((entry) => entry.member.id === member.id);

const rows = async (member: Member) =>
  (
    await env.DB.prepare(
      "SELECT id, note, ended_at, opened_at FROM reports WHERE user_id = ? ORDER BY created_at, rowid",
    )
      .bind(member.id)
      .all<{ id: string; note: string; ended_at: number | null; opened_at: number | null }>()
  ).results;

/** An admin as the portal's session names one. The audit log takes any id. */
const adminActor = (): Actor => ({ id: newId(), name: "Admin", via: "portal" });

describe("reporting a problem with a page", () => {
  it("shares the page for thirty days, with the member's words, and says so in the activity log", async () => {
    const alice = await createUser("Alice");
    const item = await savedPage(alice);
    expect(await current(alice, item)).toBeNull();
    expect(await listed(alice)).toEqual([]);

    const before = Date.now();
    const made = await report(alice, item, { note: "  The code block lost its line breaks.  " });
    expect(made.status).toBe(200);
    const share = (await shared(made)) as ItemReport;
    expect(share).toMatchObject({ note: "The code block lost its line breaks.", openedAt: null });
    expect(share.createdAt).toBeGreaterThanOrEqual(before);
    expect(share.until - share.createdAt).toBe(REPORT_DAYS * 86_400_000);
    expect(REPORT_DAYS).toBe(30);
    expect(await current(alice, item)).toEqual(share);

    // The portal lists it: the address, the title, the member and their words.
    const [entry] = await listed(alice);
    expect(entry).toMatchObject({
      id: share.id,
      member: { id: alice.id, name: "Alice" },
      title: "On saving things",
      note: "The code block lost its line breaks.",
      type: "article",
      status: "ready",
      until: share.until,
      openedAt: null,
    });
    expect(entry?.url).toMatch(/^https:\/\/example\.com\/reported-/);

    // One line of the activity log, by the member, in words that say who can now see the page.
    const lines = await ownLines(alice);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      role: "owner",
      origin: null,
      action: "report_problem",
      targetType: "item",
      targetId: item,
      summary: "Shared “On saving things” with the admin for 30 days",
      reason: "The code block lost its line breaks.",
      undoneAt: null,
    });
  });

  it("keeps a share as it was made when the page is reported again", async () => {
    const alice = await createUser("Alice");
    const item = await savedPage(alice);
    const first = (await shared(await report(alice, item, { note: "First words" }))) as ItemReport;
    const again = await shared(await report(alice, item, { note: "Other words" }));
    // The thirty days do not start again, and nothing is added to the log.
    expect(again).toEqual(first);
    expect(await ownLines(alice)).toHaveLength(1);
    expect(await rows(alice)).toHaveLength(1);

    // Two reports at once make one share, and both are told of it.
    const other = await savedPage(alice);
    const both = await Promise.all([report(alice, other), report(alice, other)]);
    expect(both.map((response) => response.status)).toEqual([200, 200]);
    const [one, two] = await Promise.all(both.map(shared));
    expect(one?.id).toBe(two?.id);
    expect((await rows(alice)).filter((row) => row.id === one?.id)).toHaveLength(1);
    expect(await ownLines(alice)).toHaveLength(2);
  });

  it("takes a note of 500 characters at most, and none at all", async () => {
    const alice = await createUser("Alice");
    const item = await savedPage(alice);
    expect((await report(alice, item, { note: "x".repeat(REPORT_NOTE_MAX + 1) })).status).toBe(400);
    expect((await report(alice, item, { note: 7 })).status).toBe(400);
    expect((await report(alice, item, null)).status).toBe(400);
    expect(await current(alice, item)).toBeNull();
    expect(await ownLines(alice)).toEqual([]);

    const made = await shared(await report(alice, item, {}));
    expect(made?.note).toBe("");
    // The log's line gives the reason the member gave by reporting.
    expect((await ownLines(alice))[0]?.reason).toBe("To have a problem with it looked at.");
    const other = await savedPage(alice);
    const longest = await report(alice, other, { note: "x".repeat(REPORT_NOTE_MAX) });
    expect((await shared(longest))?.note).toHaveLength(REPORT_NOTE_MAX);
  });

  it("is told that a page does not exist when it is not there to share", async () => {
    const alice = await createUser("Alice");
    for (const response of [
      await report(alice, "no-such-item"),
      await call("/items/no-such-item/report", { cookie: alice.cookie }),
      await stop(alice, "no-such-item"),
    ]) {
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "not found" });
    }
    expect((await call("/items/no-such-item/report")).status).toBe(401);
  });
});

describe("a share ends", () => {
  it("when its member stops it from the page, which the activity log shows as taken back", async () => {
    const alice = await createUser("Alice");
    const item = await savedPage(alice);
    const share = (await shared(await report(alice, item, { note: "Cut off" }))) as ItemReport;
    const admin = adminActor();
    expect(await readReport(testEnv, admin, share.id)).toMatchObject({ id: share.id });

    const stopped = await stop(alice, item);
    expect(stopped.status).toBe(200);
    expect(await stopped.json()).toEqual({ report: null, answered: null });
    expect(await current(alice, item)).toBeNull();
    expect(await listed(alice)).toEqual([]);
    const gone = { error: "This page is not shared, or no longer.", kind: "missing" };
    expect(await readReport(testEnv, admin, share.id)).toEqual(gone);
    expect(await readReportCopy(testEnv, admin, share.id)).toEqual(gone);
    // The member's words go with the share, at once: the row that waits for the sweep is empty.
    expect(await rows(alice)).toMatchObject([{ id: share.id, note: "" }]);
    expect((await rows(alice))[0]?.ended_at).not.toBeNull();
    const [line] = await ownLines(alice);
    expect(line?.undoneAt).not.toBeNull();

    // Stopping what is not shared changes nothing, and is no error.
    expect((await stop(alice, item)).status).toBe(200);
    expect(await ownLines(alice)).toHaveLength(1);

    // The page can be shared again: a new share, and a new line.
    const again = (await shared(
      await report(alice, item, { note: "Still cut off" }),
    )) as ItemReport;
    expect(again.id).not.toBe(share.id);
    expect(again.openedAt).toBeNull();
    expect((await listed(alice)).map((entry) => entry.id)).toEqual([again.id]);
    expect(await ownLines(alice)).toHaveLength(2);
  });

  it("when its member undoes the line of the activity log", async () => {
    const alice = await createUser("Alice");
    const item = await savedPage(alice);
    const share = (await shared(await report(alice, item, { note: "Cut off" }))) as ItemReport;
    const [line] = await ownLines(alice);
    const undone = await call(`/activity/${line?.id}/undo`, {
      method: "POST",
      cookie: alice.cookie,
    });
    expect(undone.status).toBe(200);
    expect(await current(alice, item)).toBeNull();
    expect(await listed(alice)).toEqual([]);
    expect(await rows(alice)).toMatchObject([{ id: share.id, note: "" }]);
    // Undone once: a second Undo is told so, and the page stays unshared.
    const twice = await call(`/activity/${line?.id}/undo`, {
      method: "POST",
      cookie: alice.cookie,
    });
    expect(twice.status).toBe(409);
    // Another member's Undo reaches nothing.
    const bob = await createUser("Bob");
    const bobs = await savedPage(alice);
    await report(alice, bobs);
    const [newest] = await ownLines(alice);
    expect(
      (await call(`/activity/${newest?.id}/undo`, { method: "POST", cookie: bob.cookie })).status,
    ).toBe(404);
    expect(await current(alice, bobs)).not.toBeNull();
  });

  it("by itself after thirty days, and makes way for a new one", async () => {
    const alice = await createUser("Alice");
    const item = await savedPage(alice);
    const share = (await shared(await report(alice, item, { note: "Cut off" }))) as ItemReport;
    const admin = adminActor();
    const lastMoment = share.until - 1;
    expect((await listed(alice, lastMoment)).map((entry) => entry.id)).toEqual([share.id]);
    expect(await listed(alice, share.until)).toEqual([]);
    expect(await readReport(testEnv, admin, share.id, share.until)).toEqual({
      error: "This page is not shared, or no longer.",
      kind: "missing",
    });
    expect(await readReportCopy(testEnv, admin, share.id, share.until)).toEqual({
      error: "This page is not shared, or no longer.",
      kind: "missing",
    });

    // Thirty days on, before the schedule swept it: the member sees none, and can share anew.
    await env.DB.prepare("UPDATE reports SET created_at = ?, expires_at = ? WHERE id = ?")
      .bind(Date.now() - REPORT_MS - 1000, Date.now() - 1000, share.id)
      .run();
    expect(await current(alice, item)).toBeNull();
    expect(await listed(alice)).toEqual([]);
    const next = (await shared(await report(alice, item, { note: "Again" }))) as ItemReport;
    expect(next.id).not.toBe(share.id);
    expect((await rows(alice)).map((row) => [row.id, row.note, row.ended_at !== null])).toEqual([
      [share.id, "", true],
      [next.id, "Again", false],
    ]);
  });

  it("and its row is deleted by the schedule, whether stopped or run out, and no other", async () => {
    const alice = await createUser("Alice");
    const [stopped, ranOut, open] = [
      await savedPage(alice),
      await savedPage(alice),
      await savedPage(alice),
    ];
    for (const item of [stopped, ranOut, open]) await report(alice, item, { note: "Words" });
    await stop(alice, stopped);
    await env.DB.prepare("UPDATE reports SET expires_at = ? WHERE user_id = ? AND item_id = ?")
      .bind(Date.now() - 1, alice.id, ranOut)
      .run();
    expect(await rows(alice)).toHaveLength(3);

    // As the schedule runs it: the removals step, which counts what it deleted.
    const counts = await runJob(testEnv, "removals", false);
    expect(counts.reports).toBeGreaterThanOrEqual(2);
    const left = await rows(alice);
    expect(left).toHaveLength(1);
    expect((await current(alice, open))?.id).toBe(left[0]?.id);
    // Safe to run twice: nothing more of hers goes.
    await endExpiredReports(env.DB);
    expect(await rows(alice)).toEqual(left);
    // The log keeps its three lines: what was shared and when stays on the member's record.
    expect(await ownLines(alice)).toHaveLength(3);
  });

  it("with the page: hidden while it is in Deleted, gone when it is deleted for good", async () => {
    const alice = await createUser("Alice");
    const item = await savedPage(alice);
    const share = (await shared(await report(alice, item, { note: "Cut off" }))) as ItemReport;
    const admin = adminActor();
    const count = await openReports(testEnv);

    expect((await call(`/items/${item}`, { method: "DELETE", cookie: alice.cookie })).ok).toBe(
      true,
    );
    expect(await listed(alice)).toEqual([]);
    expect(await openReports(testEnv)).toBe(count - 1);
    expect(await readReport(testEnv, admin, share.id)).toEqual({
      error: "This page is not shared, or no longer.",
      kind: "missing",
    });
    expect(await readReportCopy(testEnv, admin, share.id)).toEqual({
      error: "This page is not shared, or no longer.",
      kind: "missing",
    });
    // A page in Deleted is not there to report either.
    expect((await report(alice, item)).status).toBe(404);

    // Put back, it is shared as before, for what is left of its thirty days.
    expect(
      (await call(`/items/${item}/restore`, { method: "POST", cookie: alice.cookie })).ok,
    ).toBe(true);
    expect(await current(alice, item)).toEqual(share);
    expect((await listed(alice)).map((entry) => entry.id)).toEqual([share.id]);

    // Deleted for good, the share goes with it.
    await call(`/items/${item}`, { method: "DELETE", cookie: alice.cookie });
    const purged = await call(`/items/${item}?permanently=true`, {
      method: "DELETE",
      cookie: alice.cookie,
    });
    expect(purged.ok).toBe(true);
    expect(await rows(alice)).toEqual([]);
    expect(await readReport(testEnv, admin, share.id)).toEqual({
      error: "This page is not shared, or no longer.",
      kind: "missing",
    });
  });

  it("with the admin's answer, which its member reads on the page for thirty days (#758)", async () => {
    const alice = await createUser("Alice");
    const item = await savedPage(alice);
    const made = (await shared(await report(alice, item, { note: "Her words" }))) as ItemReport;
    const admin = adminActor();
    const count = await openReports(testEnv);
    for (const input of [{}, { answer: "nonsense" }, { answer: "fixed", words: "x".repeat(501) }])
      expect(await answerReport(testEnv, admin, made.id, input)).toMatchObject({ kind: "refused" });
    expect(await answerReport(testEnv, admin, "no-such", { answer: "looked" })).toMatchObject({
      kind: "missing",
    });
    const given = { answer: "fixed", words: " The table is whole again. " };
    expect(await answerReport(testEnv, admin, made.id, given)).toEqual({ ok: true });

    // The page is closed to the admin, and nobody counts it as waiting.
    const gone = { error: "This page is not shared, or no longer.", kind: "missing" };
    expect(await listed(alice)).toEqual([]);
    expect(await openReports(testEnv)).toBe(count - 1);
    expect(await readReport(testEnv, admin, made.id)).toEqual(gone);
    expect(await readReportCopy(testEnv, admin, made.id)).toEqual(gone);
    expect(await answerReport(testEnv, admin, made.id, given)).toEqual(gone);
    // One record, of the share's id alone; and the member's note is gone.
    const { results } = await env.DB.prepare(
      "SELECT action, subject, before, after FROM admin_audit WHERE admin_id = ?",
    )
      .bind(admin.id)
      .all();
    expect(results).toEqual([
      { action: "report.done", subject: made.id, before: null, after: null },
    ]);
    expect((await rows(alice))[0]?.note).toBe("");

    const read = await state(alice, item);
    expect(read).toEqual({
      report: null,
      answered: {
        answer: "fixed",
        words: "The table is whole again.",
        answeredAt: expect.any(Number),
      },
    });
    // Undo in the activity log comes too late to change it, and the schedule leaves it.
    const [line] = await ownLines(alice);
    await call(`/activity/${line?.id}/undo`, { method: "POST", cookie: alice.cookie });
    await endExpiredReports(env.DB);
    expect(await state(alice, item)).toEqual(read);

    // A new share takes its place, and when that is stopped nothing old comes back.
    await report(alice, item);
    expect(await state(alice, item)).toMatchObject({ report: { note: "" }, answered: null });
    await stop(alice, item);
    expect(await state(alice, item)).toEqual({ report: null, answered: null });
  });

  it("and the answer's row goes thirty days after it", async () => {
    const alice = await createUser("Alice");
    const item = await savedPage(alice);
    const made = (await shared(await report(alice, item))) as ItemReport;
    const then = Date.now() - REPORT_ANSWER_MS;
    await answerReport(testEnv, adminActor(), made.id, { answer: "site" }, then + 60_000);
    expect((await state(alice, item)).answered).toMatchObject({ answer: "site", words: null });
    await endExpiredReports(env.DB);
    expect(await rows(alice)).toHaveLength(1);
    await env.DB.prepare("UPDATE reports SET answered_at = ? WHERE id = ?")
      .bind(then, made.id)
      .run();
    expect((await state(alice, item)).answered).toBeNull();
    await endExpiredReports(env.DB);
    expect(await rows(alice)).toEqual([]);
  });

  it("is hidden while its member's account is on its way out", async () => {
    const alice = await createUser("Alice");
    const item = await savedPage(alice);
    const share = (await shared(await report(alice, item))) as ItemReport;
    await env.DB.prepare("UPDATE users SET paused_at = ?1, removal_at = ?1 WHERE id = ?2")
      .bind(Date.now() + 86_400_000, alice.id)
      .run();
    expect(await listed(alice)).toEqual([]);
    expect(await readReport(testEnv, adminActor(), share.id)).toEqual({
      error: "This page is not shared, or no longer.",
      kind: "missing",
    });
    // The account is kept after all: the share is as it was.
    await env.DB.prepare("UPDATE users SET paused_at = NULL, removal_at = NULL WHERE id = ?")
      .bind(alice.id)
      .run();
    expect((await listed(alice)).map((entry) => entry.id)).toEqual([share.id]);
  });
});

describe("what the admin reads of a shared page", () => {
  const audit = async (actor: Actor) =>
    (
      await env.DB.prepare(
        "SELECT action, subject, before, after FROM admin_audit WHERE admin_id = ? ORDER BY seq",
      )
        .bind(actor.id)
        .all<{ action: string; subject: string; before: string | null; after: string | null }>()
    ).results;

  it("is the page as it was saved and read, and each read is recorded by the share's id", async () => {
    const alice = await createUser("Alice");
    const item = await savedPage(alice);
    const share = (await shared(await report(alice, item, { note: "Cut off" }))) as ItemReport;
    const admin = adminActor();

    const at = Date.now();
    const detail = await readReport(testEnv, admin, share.id, at);
    if ("error" in detail) throw new Error(detail.error);
    expect(detail).toMatchObject({
      id: share.id,
      note: "Cut off",
      title: "On saving things",
      status: "ready",
      itemError: null,
      // Opened now, for the first time.
      openedAt: at,
      copy: { method: "client", contentType: "text/html" },
      textCut: false,
    });
    expect(detail.copy?.size).toBeGreaterThan(100);
    expect(detail.extraction?.extractor).toBeTruthy();
    expect(detail.text).toContain("Paragraph 5 of an article the reader saved from their browser");
    expect(detail.text).toContain("const saved = await library.save(url);");
    // Every stage the page went through, each with how it ended.
    const stages = Object.fromEntries(detail.stages.map((stage) => [stage.stage, stage.status]));
    expect(stages).toMatchObject({ snapshot: "done", extract: "done" });

    // The member is shown when the admin first opened it, and a later read does not move it.
    expect((await current(alice, item))?.openedAt).toBe(at);
    const later = await readReport(testEnv, admin, share.id, at + 60_000);
    expect(later).toMatchObject({ openedAt: at });
    expect((await current(alice, item))?.openedAt).toBe(at);

    // The saved copy, byte for byte.
    const copy = await readReportCopy(testEnv, admin, share.id);
    if ("error" in copy) throw new Error(copy.error);
    expect(copy.contentType).toBe("text/html");
    expect(new TextDecoder().decode(copy.bytes)).toBe(ARTICLE);

    // Two reads and a download: three records, which name the share and nothing of the page.
    expect(await audit(admin)).toEqual([
      { action: "report.read", subject: share.id, before: null, after: null },
      { action: "report.read", subject: share.id, before: null, after: null },
      { action: "report.copy", subject: share.id, before: null, after: null },
    ]);
  });

  it("is what went wrong, for a page that could not be saved", async () => {
    const alice = await createUser("Alice");
    // Saved by its address alone, and the site could not be read.
    queued.length = 0;
    const saved = await call("/items", {
      method: "POST",
      cookie: alice.cookie,
      body: JSON.stringify({ url: `https://example.com/unreadable-${newId()}` }),
    });
    const { id: item } = (await saved.json()) as { id: string };
    await drainQueue(
      {
        ...noFetch,
        fetchPage: async () => {
          throw new TryLater("The site answered 503.");
        },
      },
      10,
    );
    await settleBackground();
    const share = (await shared(await report(alice, item, { note: "Never opens" }))) as ItemReport;
    const admin = adminActor();
    const detail = await readReport(testEnv, admin, share.id);
    if ("error" in detail) throw new Error(detail.error);
    expect(detail).toMatchObject({
      status: "failed",
      copy: null,
      extraction: null,
      text: null,
      textCut: false,
    });
    expect(detail.itemError).toContain("503");
    expect(detail.stages.find((stage) => stage.stage === "snapshot")).toMatchObject({
      status: "failed",
      error: expect.stringContaining("503"),
    });
    // No copy was kept, and nothing is recorded as handed out.
    expect(await readReportCopy(testEnv, admin, share.id)).toEqual({
      error: "No copy of this page was kept.",
      kind: "missing",
    });
    expect((await audit(admin)).map((record) => record.action)).toEqual(["report.read"]);
  });

  it("is cut at 20,000 characters of text, and the copy at 25 MB", async () => {
    const alice = await createUser("Alice");
    const long = `<!doctype html><html lang="en"><head><title>A long page</title></head><body><article>
<h1>A long page</h1>${Array.from({ length: 400 }, (_, i) => `<p>Paragraph ${i} of a very long article, with enough words in it to fill a line and a half of the reader.</p>`).join("\n")}
</article></body></html>`;
    const item = await savedPage(alice, long);
    const share = (await shared(await report(alice, item))) as ItemReport;
    const admin = adminActor();
    const detail = await readReport(testEnv, admin, share.id);
    if ("error" in detail) throw new Error(detail.error);
    expect(detail.text).toHaveLength(20_000);
    expect(detail.textCut).toBe(true);

    await env.DB.prepare("UPDATE snapshots SET size = ? WHERE user_id = ? AND item_id = ?")
      .bind(25 * 1024 * 1024 + 1, alice.id, item)
      .run();
    expect(await readReportCopy(testEnv, admin, share.id)).toEqual({
      error: "The saved copy is too large to hand out here.",
      kind: "refused",
    });
    expect((await audit(admin)).map((record) => record.action)).toEqual(["report.read"]);
  });
});

/**
 * A library in its member's store (decision 1153, #558): the share is a row of the store, the
 * register holds a mark that says where it is, and the portal reads it from the store.
 */
describe("a share of a page in a member's own store", () => {
  const marks = async (member: Member) =>
    (
      await env.DB.prepare("SELECT id, expires_at FROM report_marks WHERE user_id = ?")
        .bind(member.id)
        .all<{ id: string; expires_at: number }>()
    ).results;
  const inStore = async (member: Member) =>
    (
      await libraryOf(testEnv, member.id, "own")
        .prepare("SELECT id, note, ended_at, opened_at FROM reports WHERE user_id = ?")
        .bind(member.id)
        .all<{ id: string; note: string; ended_at: number | null; opened_at: number | null }>()
    ).results;
  const audited = async (id: string) =>
    (
      await env.DB.prepare("SELECT action FROM admin_audit WHERE subject = ? ORDER BY seq")
        .bind(id)
        .all<{ action: string }>()
    ).results.map((row) => row.action);

  it("is listed, read and handed out by the portal as one in the database is", async () => {
    const cy = await createUser("Cy");
    const item = await savedPage(cy);
    await moveToStore(cy.id);
    // Dee's library stays in the database: both are on the portal's one list.
    const dee = await createUser("Dee");
    const hers = (await shared(
      await report(dee, await savedPage(dee), { note: "Dee's words" }),
    )) as ItemReport;

    const count = await openReports(testEnv);
    const share = (await shared(
      await report(cy, item, { note: "The table fell apart" }),
    )) as ItemReport;
    expect(await current(cy, item)).toEqual(share);
    // The share is the store's, with the member's words. The register holds where it is, only.
    expect(await inStore(cy)).toMatchObject([{ id: share.id, note: "The table fell apart" }]);
    expect(await marks(cy)).toEqual([{ id: share.id, expires_at: share.until }]);
    expect(await marks(dee)).toEqual([]);
    expect(await openReports(testEnv)).toBe(count + 1);
    expect(await listed(cy)).toMatchObject([
      { id: share.id, member: { id: cy.id, name: "Cy" }, note: "The table fell apart" },
    ]);
    expect(await listed(dee)).toMatchObject([{ id: hers.id, note: "Dee's words" }]);

    const admin = adminActor();
    const read = await readReport(testEnv, admin, share.id);
    expect(read).toMatchObject({ id: share.id, title: "On saving things" });
    expect((read as { text: string }).text).toContain("saving");
    expect((await inStore(cy))[0]?.opened_at).not.toBeNull();
    const copy = await readReportCopy(testEnv, admin, share.id);
    expect((copy as { bytes: ArrayBuffer }).bytes.byteLength).toBeGreaterThan(0);
    // Each is in the audit log, by the share's id alone.
    expect(await audited(share.id)).toEqual(["report.read", "report.copy"]);
  });

  it("ends when its member stops it or it runs out, and the store lets go of it", async () => {
    const cy = await createUser("Cy");
    const [stopped, undone, ranOut] = [
      await savedPage(cy),
      await savedPage(cy),
      await savedPage(cy),
    ];
    await moveToStore(cy.id);
    const admin = adminActor();
    const gone = { error: "This page is not shared, or no longer.", kind: "missing" };
    const first = (await shared(await report(cy, stopped))) as ItemReport;
    const second = (await shared(await report(cy, undone))) as ItemReport;
    const third = (await shared(await report(cy, ranOut))) as ItemReport;
    expect(await marks(cy)).toHaveLength(3);

    // Stopped from the page, and stopped with Undo in the activity log: the mark goes with it.
    expect((await stop(cy, stopped)).status).toBe(200);
    const [line] = (await ownLines(cy)).filter((entry) => entry.targetId === undone);
    const undo = await call(`/activity/${line?.id}/undo`, { method: "POST", cookie: cy.cookie });
    expect(undo.status).toBe(200);
    expect((await marks(cy)).map((mark) => mark.id)).toEqual([third.id]);
    expect(await readReport(testEnv, admin, first.id)).toEqual(gone);
    expect(await readReport(testEnv, admin, second.id)).toEqual(gone);
    expect(await listed(cy)).toMatchObject([{ id: third.id }]);

    // Run out: the portal shows it no longer, the register's step forgets the mark, and the
    // store's own housekeeping deletes the rows.
    expect(await listed(cy, third.until)).toEqual([]);
    expect(await readReportCopy(testEnv, admin, third.id, third.until)).toEqual(gone);
    await env.DB.prepare("UPDATE report_marks SET expires_at = ? WHERE id = ?")
      .bind(Date.now() - 1, third.id)
      .run();
    await runJob(testEnv, "removals", false);
    expect(await marks(cy)).toEqual([]);
    await runInDurableObject(storeOf(testEnv, cy.id), async (store) => {
      const { memberEnv } = store as unknown as { memberEnv(member: string): Env };
      await memberUpkeep(memberEnv.call(store, cy.id), cy.id, third.until);
    });
    expect(await inStore(cy)).toEqual([]);
  });

  it("is answered in its store, which keeps the answer and then lets go of it (#758)", async () => {
    const cy = await createUser("Cy");
    const item = await savedPage(cy);
    await moveToStore(cy.id);
    const made = (await shared(await report(cy, item, { note: "Cy's words" }))) as ItemReport;
    const admin = adminActor();
    const at = Date.now();
    const given = { answer: "working", words: "Soon." };
    expect(await answerReport(testEnv, admin, made.id, given, at)).toEqual({ ok: true });
    expect(await marks(cy)).toEqual([]);
    expect(await listed(cy)).toEqual([]);
    expect(await audited(made.id)).toEqual(["report.done"]);
    expect(await inStore(cy)).toMatchObject([{ id: made.id, note: "", ended_at: at }]);
    expect(await state(cy, item)).toEqual({
      report: null,
      answered: { answer: "working", words: "Soon.", answeredAt: at },
    });
    const upkeep = (when: number) =>
      runInDurableObject(storeOf(testEnv, cy.id), async (store) => {
        const { memberEnv } = store as unknown as { memberEnv(member: string): Env };
        return memberUpkeep(memberEnv.call(store, cy.id), cy.id, when);
      });
    await upkeep(at + REPORT_ANSWER_MS - 1);
    expect(await inStore(cy)).toHaveLength(1);
    await upkeep(at + REPORT_ANSWER_MS);
    expect(await inStore(cy)).toEqual([]);
  });

  it("shows nothing of a page in Deleted, or of an account on its way out", async () => {
    const cy = await createUser("Cy");
    const [kept, deleted] = [await savedPage(cy), await savedPage(cy)];
    await moveToStore(cy.id);
    const first = (await shared(await report(cy, kept))) as ItemReport;
    const second = (await shared(await report(cy, deleted))) as ItemReport;
    const admin = adminActor();
    const gone = { error: "This page is not shared, or no longer.", kind: "missing" };

    await call(`/items/${deleted}`, { method: "DELETE", cookie: cy.cookie });
    expect(await readReport(testEnv, admin, second.id)).toEqual(gone);
    expect((await listed(cy)).map((entry) => entry.id)).toEqual([first.id]);

    const count = await openReports(testEnv);
    await env.DB.prepare("UPDATE users SET paused_at = ?1, removal_at = ?1 WHERE id = ?2")
      .bind(Date.now() + 86_400_000, cy.id)
      .run();
    // The first page's count is of the marks: it still held the share of the page in Deleted.
    expect(await openReports(testEnv)).toBe(count - 2);
    expect(await readReport(testEnv, admin, first.id)).toEqual(gone);
    expect(await readReportCopy(testEnv, admin, first.id)).toEqual(gone);
    // Nothing was written to the audit log for what was not shown.
    expect(await audited(first.id)).toEqual([]);
    // The account stays: the test files share one database, and another's removals would take it.
    await env.DB.prepare("UPDATE users SET paused_at = NULL, removal_at = NULL WHERE id = ?")
      .bind(cy.id)
      .run();
  });
});
