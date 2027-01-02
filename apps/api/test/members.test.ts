/**
 * Pausing, resuming and removing members (milestone 19, criteria 11 and 12; docs/accounts.md).
 * A paused account is refused at every door and nothing runs for it, and resuming gives back all
 * of it. A removed account can be had back for 30 days; after that the `removals` step deletes
 * every row, file, vector and the Librarian's own state, and the member's id is found nowhere but
 * in the audit log's records of what the admin did.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { beforeEach, describe, expect, it } from "vitest";
import { FILE_PREFIXES, MEMBER_TABLES, RemovalsFailed, runRemovals } from "../src/account-removal";
import type { Actor } from "../src/admin-audit";
import { type AgentRuntime, type AgentTask, agentRuntime } from "../src/agent/runtime";
import { librarianSchedule, publicistSchedule } from "../src/agent/schedule";
import { AssistantService } from "../src/assistant-service";
import { forgetSessions } from "../src/auth";
import { Chat } from "../src/chat";
import { changeMember, REMOVAL_GRACE_MS } from "../src/members";
import { runSchedule } from "../src/periodicals";
import { recoverStalledJobs } from "../src/pipeline";
import { newId, randomToken, sha256Hex } from "../src/util";
import { faux } from "./agent";
import { SoftwareAuthenticator } from "./authenticator";
import {
  call,
  cookieFrom,
  createInvite,
  createUser,
  drainQueue,
  queued,
  settleBackground,
  testEnv,
  vectors,
  WEB_ORIGIN,
} from "./helpers";
import { everythingOf, PAGE, seed } from "./isolation-seed";

const ctx = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
} as unknown as ExecutionContext;

const EXTENSION = env.EXTENSION_ORIGINS.split(",")[0] as string;
const librarian = (userId: string) => env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId));
const connector = () => new AssistantService(ctx, testEnv);

/** An admin, as the portal names one in the audit log. */
async function admin(): Promise<Actor> {
  const { id } = await createUser("Owner");
  await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(id).run();
  return { id, name: "Owner", via: "portal" };
}

/** The admin's change, as `AdminService.changeMember` makes it. */
async function change(actor: Actor, what: Parameters<typeof changeMember>[2], id: string) {
  const changed = await changeMember(env.DB, actor, what, id);
  forgetSessions();
  return changed;
}

/** A session of the Chrome extension for this member. */
async function extensionToken(userId: string): Promise<string> {
  const token = randomToken();
  await env.DB.prepare(
    "INSERT INTO sessions (token_hash, user_id, client, created_at, expires_at) VALUES (?, ?, 'extension', ?, ?)",
  )
    .bind(await sha256Hex(token), userId, Date.now(), Date.now() + 3600_000)
    .run();
  return token;
}

const asExtension = (token: string) =>
  call("/me", { headers: { Origin: EXTENSION, Authorization: `Bearer ${token}` } });

const post = (path: string, body: unknown, cookie?: string) =>
  call(path, { method: "POST", body: JSON.stringify(body), ...(cookie ? { cookie } : {}) });

/** A member who registered with a passkey, so they can sign in again. */
async function withPasskey(name: string) {
  const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
  const start = await post("/auth/register/options", { token: await createInvite(), name });
  const registration = (await start.json()) as {
    challengeId: string;
    options: { challenge: string; user: { id: string }; rp: { id: string } };
  };
  const registered = await post("/auth/register/verify", {
    challengeId: registration.challengeId,
    response: await authenticator.register(registration.options),
    name,
  });
  const cookie = cookieFrom(registered);
  const { id } = (await registered.json()) as { id: string };
  return { id, cookie, authenticator };
}

async function signIn(authenticator: SoftwareAuthenticator, query = "") {
  const start = await post(`/auth/sign-in/options${query}`, {});
  const { challengeId, options } = (await start.json()) as {
    challengeId: string;
    options: { challenge: string };
  };
  return post(`/auth/sign-in/verify${query}`, {
    challengeId,
    response: await authenticator.signIn(options),
  });
}

const account = (id: string) =>
  env.DB.prepare("SELECT paused_at, paused_by, removal_at FROM users WHERE id = ?")
    .bind(id)
    .first<{ paused_at: number | null; paused_by: string | null; removal_at: number | null }>();

const auditOf = async (subject: string) =>
  (
    await env.DB.prepare(
      "SELECT action, admin_id, before, after FROM admin_audit WHERE subject = ? ORDER BY seq",
    )
      .bind(subject)
      .all<{ action: string; admin_id: string; before: string | null; after: string | null }>()
  ).results;

/** A runtime that only notes which accounts a schedule asked a run for. */
function watching(): { runtime: AgentRuntime; asked: Set<string> } {
  const asked = new Set<string>();
  const runtime: AgentRuntime = {
    run: async (userId: string, _task: AgentTask, operationId: string) => {
      asked.add(userId);
      return { runId: operationId, status: "started" };
    },
    ask: async () => {
      throw new Error("not asked here");
    },
    draft: async () => {
      throw new Error("not asked here");
    },
  } as unknown as AgentRuntime;
  return { runtime, asked };
}

describe("a paused member", () => {
  it("is refused at every door, and has every one back when resumed", async () => {
    const owner = await admin();
    const alice = await createUser("Alice");
    const extension = await extensionToken(alice.id);
    expect((await call("/items", { cookie: alice.cookie })).status).toBe(200);
    expect((await asExtension(extension)).status).toBe(200);
    expect(await connector().userActive(alice.id)).toBe(true);

    expect(await change(owner, "pause", alice.id)).toEqual({ state: "paused", removalAt: null });
    // The web app's session, the extension's, and the connector's token (the connector Worker
    // asks this before every call).
    expect((await call("/items", { cookie: alice.cookie })).status).toBe(401);
    expect((await asExtension(extension)).status).toBe(401);
    expect(await connector().userActive(alice.id)).toBe(false);
    expect(await connector().userGone(alice.id)).toBe(false);
    // Nor does a hand-off give a new way in, to the extension or to a connector: both send the
    // browser to sign in, as they do without a session.
    const authorize = `${env.MCP_ORIGIN}/authorize?response_type=code&client_id=https%3A%2F%2Fclaude.ai%2Foauth%2Fclient&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcallback&code_challenge=abc&code_challenge_method=S256&state=xyz`;
    for (const path of [
      `/extension-sign-in?extension=${EXTENSION.replace("chrome-extension://", "")}`,
      `/assistant-sign-in?continue=${encodeURIComponent(authorize)}`,
    ]) {
      const handed = await call(path, { cookie: alice.cookie, redirect: "manual" });
      const signedOut = await call(path, { redirect: "manual" });
      expect(handed.status, path).toBe(302);
      expect(handed.headers.get("Location"), path).toBe(signedOut.headers.get("Location"));
      expect(new URL(handed.headers.get("Location") ?? "").origin, path).toBe(
        new URL(WEB_ORIGIN).origin,
      );
    }

    expect(await change(owner, "resume", alice.id)).toEqual({ state: "open", removalAt: null });
    // The same session and the same token: nothing was signed out.
    expect((await call("/items", { cookie: alice.cookie })).status).toBe(200);
    expect((await asExtension(extension)).status).toBe(200);
    expect(await connector().userActive(alice.id)).toBe(true);

    expect((await auditOf(alice.id)).map((r) => [r.action, r.admin_id, r.before, r.after])).toEqual(
      [
        ["member.pause", owner.id, '{"state":"open"}', '{"state":"paused"}'],
        ["member.resume", owner.id, '{"state":"paused"}', '{"state":"open"}'],
      ],
    );
  });

  it("is told why at sign-in, once the passkey is accepted", async () => {
    const owner = await admin();
    const alice = await withPasskey("Alice");
    await change(owner, "pause", alice.id);
    const refused = await signIn(alice.authenticator);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({
      error: `This account is paused. Get help at ${env.SITE_ORIGIN}/support.`,
    });
    expect(refused.headers.get("Set-Cookie")).toBeNull();
    // Asking to keep the account opens nothing that the admin closed.
    expect((await signIn(alice.authenticator, "?keep=account")).status).toBe(403);
    expect((await account(alice.id))?.paused_at).not.toBeNull();
  });

  it("has no agent run, feed check or pipeline stage, and all of them again when resumed", async () => {
    const owner = await admin();
    const alice = await createUser("Alice");
    const bob = await createUser("Bob");
    const feeds: Record<string, string> = {};
    for (const user of [alice, bob]) {
      const id = newId();
      feeds[user.id] = id;
      await env.DB.prepare(
        `INSERT INTO sources (id, user_id, kind, address, title, next_check_at, created_at, updated_at)
         VALUES (?, ?, 'rss', ?, 'A feed', 0, 1, 1)`,
      )
        .bind(id, user.id, `https://feeds.example/${id}.xml`)
        .run();
    }
    // A page Alice saved just before, still waiting for its first stage.
    queued.length = 0;
    const saved = await post(
      "/items",
      { url: "https://example.com/waiting", html: PAGE },
      alice.cookie,
    );
    const { id: item } = (await saved.json()) as { id: string };
    const status = async () =>
      (
        await env.DB.prepare("SELECT status FROM items WHERE id = ?")
          .bind(item)
          .first<{ status: string }>()
      )?.status;
    const first = await status();

    await change(owner, "pause", alice.id);

    // The agents' schedules ask for no run, and a run asked for anyway does not start.
    const paused = watching();
    await librarianSchedule(testEnv, paused.runtime, Date.now(), { force: true });
    await publicistSchedule(testEnv, paused.runtime, Date.now(), { force: true });
    expect(paused.asked.has(bob.id)).toBe(true);
    expect(paused.asked.has(alice.id)).toBe(false);
    expect(
      await agentRuntime(testEnv).run(alice.id, { kind: "review" }, `review:${newId()}`),
    ).toMatchObject({ status: "skipped" });
    const untouched = await runInDurableObject(librarian(alice.id), (_instance, state) =>
      state.storage.sql.exec("SELECT COUNT(*) AS n FROM librarian_runs").one(),
    );
    expect(untouched.n).toBe(0);

    // The feed schedule queues Bob's check and not Alice's.
    await runSchedule(testEnv, Date.now());
    const checks = () =>
      queued.flatMap((m) => (m.stage === "check" ? [(m as { sourceId: string }).sourceId] : []));
    expect(checks()).toContain(feeds[bob.id]);
    expect(checks()).not.toContain(feeds[alice.id]);

    // The stage that was waiting does not run, and the sweep for stalled stages leaves it.
    queued.splice(
      0,
      queued.length,
      ...queued.filter((m) => "userId" in m && m.userId === alice.id),
    );
    expect(queued.length).toBeGreaterThan(0);
    await drainQueue();
    await settleBackground();
    expect(await status()).toBe(first);
    await env.DB.prepare("UPDATE jobs SET updated_at = 0 WHERE user_id = ?").bind(alice.id).run();
    await recoverStalledJobs(testEnv);
    expect(queued.filter((m) => "userId" in m && m.userId === alice.id)).toEqual([]);

    await change(owner, "resume", alice.id);
    const resumed = watching();
    await librarianSchedule(testEnv, resumed.runtime, Date.now(), { force: true });
    expect(resumed.asked.has(alice.id)).toBe(true);
    await env.DB.prepare("UPDATE sources SET next_check_at = 0 WHERE user_id = ?")
      .bind(alice.id)
      .run();
    await runSchedule(testEnv, Date.now());
    expect(checks()).toContain(feeds[alice.id]);
    // The waiting stage is taken up again, and the page is processed.
    queued.length = 0;
    await recoverStalledJobs(testEnv);
    queued.splice(
      0,
      queued.length,
      ...queued.filter((m) => "userId" in m && m.userId === alice.id),
    );
    expect(queued.length).toBeGreaterThan(0);
    await drainQueue();
    await settleBackground();
    expect(await status()).toBe("ready");
  });

  it("keeps the library as it was", async () => {
    const owner = await admin();
    const alice = await createUser("Alice");
    await seed(alice);
    const before = await everythingOf(alice.id);
    await change(owner, "pause", alice.id);
    await change(owner, "resume", alice.id);
    expect(await everythingOf(alice.id)).toEqual(before);
  });

  it("cannot be an admin, and each change is made and recorded once", async () => {
    const owner = await admin();
    const other = await admin();
    expect(await change(owner, "pause", other.id)).toEqual({
      error: "An admin's account cannot be paused or removed.",
      status: 409,
    });
    expect(await change(owner, "remove", other.id)).toMatchObject({ status: 409 });
    expect(await change(owner, "pause", "no-such-member")).toEqual({
      error: "no such member",
      status: 404,
    });

    const alice = await createUser("Alice");
    // Two presses at the same moment.
    const twice = await Promise.all([
      change(owner, "pause", alice.id),
      change(owner, "pause", alice.id),
    ]);
    expect(twice.filter((answer) => "state" in answer)).toHaveLength(1);
    expect(twice.filter((answer) => "error" in answer)).toEqual([
      { error: "This account is already paused.", status: 409 },
    ]);
    expect(await change(owner, "resume", alice.id)).toMatchObject({ state: "open" });
    expect(await change(owner, "resume", alice.id)).toMatchObject({ status: 409 });
    expect((await auditOf(alice.id)).map((r) => r.action)).toEqual([
      "member.pause",
      "member.resume",
    ]);
    expect(await auditOf(other.id)).toEqual([]);
  });
});

describe("removing a member", () => {
  it("closes the account at once and can be undone for 30 days", async () => {
    const owner = await admin();
    const alice = await createUser("Alice");
    const at = Date.now();
    const removed = await change(owner, "remove", alice.id);
    expect(removed).toMatchObject({ state: "leaving" });
    const removalAt = (removed as { removalAt: number }).removalAt;
    expect(removalAt).toBeGreaterThanOrEqual(at + REMOVAL_GRACE_MS);
    expect(removalAt).toBeLessThan(at + REMOVAL_GRACE_MS + 60_000);
    expect((await call("/items", { cookie: alice.cookie })).status).toBe(401);
    // Not a pause that "resume" ends: the removal is taken back as such.
    expect(await change(owner, "resume", alice.id)).toMatchObject({ status: 409 });
    // Nothing is deleted before its time, whenever the step runs.
    await runRemovals(testEnv);
    expect(await account(alice.id)).not.toBeNull();

    expect(await change(owner, "restore", alice.id)).toEqual({ state: "open", removalAt: null });
    expect((await call("/items", { cookie: alice.cookie })).status).toBe(200);
    expect(await account(alice.id)).toEqual({ paused_at: null, paused_by: null, removal_at: null });

    // Once the 30 days are over, the removal stands.
    await change(owner, "remove", alice.id);
    await env.DB.prepare("UPDATE users SET removal_at = ? WHERE id = ?")
      .bind(Date.now() - 1, alice.id)
      .run();
    expect(await change(owner, "restore", alice.id)).toMatchObject({ status: 409 });
    expect((await auditOf(alice.id)).map((r) => r.action)).toEqual([
      "member.remove",
      "member.restore",
      "member.remove",
    ]);
    expect(JSON.parse((await auditOf(alice.id))[0]?.after ?? "{}")).toEqual({
      state: "leaving",
      removalAt,
    });
  });

  it("lets a member delete their own account, and keep it by signing in within 30 days", async () => {
    const alice = await withPasskey("Alice");
    const bob = await createUser("Bob");
    // The account's name is typed, so no stray call closes an account: not another name, and
    // not Alice's name from Bob's session.
    expect((await post("/membership/leave", { name: "Alicia" }, alice.cookie)).status).toBe(400);
    expect((await post("/membership/leave", {}, alice.cookie)).status).toBe(400);
    expect((await post("/membership/leave", { name: "Alice" }, bob.cookie)).status).toBe(400);
    // Nor the extension's session, which a browser keeps for months: only the web app's own.
    const fromExtension = await call("/membership/leave", {
      method: "POST",
      body: JSON.stringify({ name: "Alice" }),
      headers: { Origin: EXTENSION, Authorization: `Bearer ${await extensionToken(alice.id)}` },
    });
    expect(fromExtension.status).toBe(403);
    expect(await account(alice.id)).toMatchObject({ paused_at: null });
    expect(await account(bob.id)).toMatchObject({ paused_at: null });

    const at = Date.now();
    const left = await post("/membership/leave", { name: "Alice" }, alice.cookie);
    expect(left.status).toBe(200);
    const { removalAt } = (await left.json()) as { removalAt: number };
    expect(removalAt).toBeGreaterThanOrEqual(at + REMOVAL_GRACE_MS);
    expect(left.headers.get("Set-Cookie")).toMatch(/^__Host-session=;/);
    expect((await call("/items", { cookie: alice.cookie })).status).toBe(401);
    expect(await account(alice.id)).toMatchObject({ paused_by: "member", removal_at: removalAt });

    // Signing in says what happened and opens nothing by itself.
    const told = await signIn(alice.authenticator);
    expect(told.status).toBe(409);
    expect(((await told.json()) as { error: string }).error).toBe(
      `You deleted this account. It will be gone for good on ${new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" }).format(removalAt)}. Until then you can keep it.`,
    );
    expect(await account(alice.id)).toMatchObject({ removal_at: removalAt });

    const kept = await signIn(alice.authenticator, "?keep=account");
    expect(kept.status).toBe(200);
    expect(await account(alice.id)).toEqual({ paused_at: null, paused_by: null, removal_at: null });
    expect((await call("/items", { cookie: cookieFrom(kept) })).status).toBe(200);
    // The session from before works again as well: nothing was signed out.
    expect((await call("/items", { cookie: alice.cookie })).status).toBe(200);
  });

  it("does not let a member keep an account whose 30 days are over, or an admin delete theirs", async () => {
    const alice = await withPasskey("Alice");
    await post("/membership/leave", { name: "Alice" }, alice.cookie);
    await env.DB.prepare("UPDATE users SET removal_at = ? WHERE id = ?")
      .bind(Date.now() - 1, alice.id)
      .run();
    const late = await signIn(alice.authenticator, "?keep=account");
    expect(late.status).toBe(403);
    expect((await account(alice.id))?.removal_at).not.toBeNull();

    const owner = await createUser("Owner");
    await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(owner.id).run();
    const refused = await post("/membership/leave", { name: "Owner" }, owner.cookie);
    expect(refused.status).toBe(409);
    expect((await call("/items", { cookie: owner.cookie })).status).toBe(200);
  });
});

/** Every table of the database, with its columns. */
async function tables(): Promise<{ name: string; columns: string[] }[]> {
  const { results } = await env.DB.prepare(
    `SELECT m.name AS name, c.name AS column FROM sqlite_master m JOIN pragma_table_info(m.name) c
     WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND m.name NOT LIKE '\\_cf\\_%' ESCAPE '\\'
       AND m.name NOT LIKE 'd1\\_%' ESCAPE '\\' AND m.name NOT LIKE 'search\\_index\\_%' ESCAPE '\\'
     ORDER BY m.name, c.cid`,
  ).all<{ name: string; column: string }>();
  const found = new Map<string, string[]>();
  for (const row of results) found.set(row.name, [...(found.get(row.name) ?? []), row.column]);
  return [...found].map(([name, columns]) => ({ name, columns }));
}

/** The tables in which some column of some row holds this text, with how many rows. */
async function tablesHolding(text: string): Promise<Record<string, number>> {
  const holding: Record<string, number> = {};
  for (const { name, columns } of await tables()) {
    const found = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM ${name} WHERE ${columns
        .map((column) => `instr(CAST("${column}" AS TEXT), ?1) > 0`)
        .join(" OR ")}`,
    )
      .bind(text)
      .first<{ n: number }>();
    if (found?.n) holding[name] = found.n;
  }
  return holding;
}

/** Every stored file whose name holds this id, wherever in the bucket it is. */
async function filesOf(userId: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const listed = await env.SNAPSHOTS.list(cursor ? { cursor } : {});
    keys.push(...listed.objects.map((object) => object.key).filter((key) => key.includes(userId)));
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  return keys.sort();
}

/** Where the app keeps a member's files, written out here so the step's own list is checked. */
const PREFIXES = ["snapshots", "renditions", "media", "captures", "incoming"];

const vectorsOf = (userId: string) =>
  [...vectors.vectors.keys()].filter((key) => key.startsWith(`${userId}|`));

/** What the Librarian's object holds: rows in its tables, and its own keys. */
const librarianState = (userId: string) =>
  runInDurableObject(librarian(userId), (_instance, state) => {
    const names = state.storage.sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
      )
      .toArray();
    let rows = 0;
    for (const { name } of names)
      rows += state.storage.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM "${name}"`).one().n;
    return { rows, keys: [...state.storage.kv.list()].length };
  });

/** A member with one of everything: rows, files under every prefix, vectors, and a Librarian that ran. */
async function full(name: string) {
  const user = await createUser(name);
  const library = await seed(user);
  for (const prefix of PREFIXES)
    await env.SNAPSHOTS.put(`${prefix}/${user.id}/${library.item}/extra.txt`, `${name}'s file`);
  await vectors.upsert(
    (
      [
        ["highlight", library.highlight],
        ["note", library.note],
        ["page", library.page],
        ["concept_page", library.page],
      ] as const
    ).map(([kind, id]) => ({ id: `${kind}:${id}`, values: [1, 0], namespace: user.id })),
  );
  const { answer } = await new Chat(env.DB, user.id).send("Is anyone there?");
  faux.setResponses([fauxAssistantMessage("I am here.")]);
  const { runId } = await agentRuntime(testEnv).run(
    user.id,
    { kind: "chat", answerId: answer.id },
    `chat:${answer.id}`,
  );
  await librarian(user.id).settle(runId);
  return { ...user, library };
}

/** A row in each table the seed leaves empty, so the member is in every table there is. */
async function everyTable(userId: string, library: { page: string; highlight: string }) {
  const at = Date.now();
  const one = async (table: string) =>
    (
      await env.DB.prepare(`SELECT id FROM ${table} WHERE user_id = ? LIMIT 1`)
        .bind(userId)
        .first<{ id: string }>()
    )?.id as string;
  const rows: [string, Record<string, unknown>][] = [
    [
      "assistant_connections",
      { id: newId(), client_name: "Claude", connected_at: at, last_used_at: at },
    ],
    [
      "assistant_sign_ins",
      { ticket_hash: newId(), request_hash: "hash", expires_at: at, created_at: at },
    ],
    [
      "auth_challenges",
      { id: newId(), challenge: "challenge", purpose: "sign-in", expires_at: at },
    ],
    ["report_marks", { id: newId(), expires_at: at }],
    ["store_moves", { asked_at: at }],
    [
      "dead_letters",
      { id: newId(), kind: "enrich", message: '{"stage":"enrich"}', created_at: at },
    ],
    [
      "bench_sign_ins",
      { ticket_hash: newId(), state_hash: "hash", expires_at: at, created_at: at },
    ],
    [
      "email_confirmations",
      {
        id: newId(),
        email: "alice-new@example.test",
        token_hash: newId(),
        created_at: at,
        expires_at: at,
      },
    ],
    [
      "concept_page_highlights",
      {
        id: newId(),
        concept_page_id: await one("concept_pages"),
        highlight_id: library.highlight,
        created_at: at,
      },
    ],
    [
      "credentials",
      { id: newId(), public_key: new Uint8Array([1, 2, 3]), counter: 0, created_at: at },
    ],
    [
      "extension_sign_ins",
      { code_hash: newId(), origin: EXTENSION, expires_at: at, created_at: at },
    ],
    [
      "identities",
      {
        id: newId(),
        provider: "google",
        subject: newId(),
        label: "alice@gmail.test",
        created_at: at,
      },
    ],
    // What the account keeps in files, measured or not (decision 870).
    ["member_storage", { measured_bytes: 1, delta_bytes: 1, updated_at: at }],
    [
      "sign_in_flows",
      {
        state_hash: newId(),
        binder_hash: "hash",
        purpose: "check",
        nonce: "nonce",
        verifier: "verifier",
        session_hash: "hash",
        expires_at: at,
      },
    ],
    [
      "idempotency_keys",
      {
        key: newId(),
        method: "POST",
        path: "/items",
        body_hash: "hash",
        state: "done",
        claim: newId(),
        created_at: at,
      },
    ],
    [
      "page_links",
      {
        id: newId(),
        source_page_id: library.page,
        target_page_id: library.page,
        relation_type_id: await one("relation_types"),
        explanation: "The same page.",
        created_at: at,
        updated_at: at,
      },
    ],
    ["push_sends", { last_push_at: at }],
    [
      "recall",
      { id: newId(), highlight_id: library.highlight, due_at: at, created_at: at, updated_at: at },
    ],
    ["reembeds", { model: "an-embedding-model", kind: "item", started_at: at }],
  ];
  for (const [table, row] of rows) {
    const columns = ["user_id", ...Object.keys(row)];
    await env.DB.prepare(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    )
      .bind(userId, ...Object.values(row))
      .run();
  }
}

const due = (userId: string) =>
  env.DB.prepare("UPDATE users SET removal_at = ? WHERE id = ?")
    .bind(Date.now() - 1, userId)
    .run();

describe("the removals step", () => {
  it("names every table that holds a member's rows, each before the tables it points to", async () => {
    const all = await tables();
    const personal = all.filter((t) => t.columns.includes("user_id")).map((t) => t.name);
    expect([...MEMBER_TABLES].sort()).toEqual(personal.sort());
    const place = new Map<string, number>(MEMBER_TABLES.map((name, index) => [name, index]));
    for (const name of MEMBER_TABLES) {
      const { results } = await env.DB.prepare(`PRAGMA foreign_key_list("${name}")`).all<{
        table: string;
      }>();
      for (const key of results) {
        if (key.table === "users" || key.table === name) continue;
        expect(place.has(key.table), `${name} points to ${key.table}`).toBe(true);
        expect(
          (place.get(name) as number) < (place.get(key.table) as number),
          `${name} must come before ${key.table}`,
        ).toBe(true);
      }
    }
    // Every other table that names an account is one the step knows about.
    const naming = all.filter((t) => !t.columns.includes("user_id")).map((t) => t.name);
    expect(naming.sort()).toEqual([
      "admin_audit",
      "admin_sessions",
      "admin_sign_ins",
      "ai_settings",
      "ai_settings_changes",
      // What the admin told every member at once.
      "announcements",
      // How each outside service last answered: a time and a kind of failure, of no member.
      "integration_state",
      "invite_requests",
      "job_runs",
      "portal_settings",
      // What everyone spent in a month, in sum: it names nobody, and outlives every account.
      "spend_months",
      // The statistics' daily figures: sums over every account, which name nobody either.
      "stat_days",
      "stat_groups",
      "stat_rolls",
      "stat_stores",
      "users",
      "x_capture_claims",
      "x_capture_posts",
      "x_captures",
      "x_compliance_jobs",
      // Posts X reported as edited, by their id: like the captures, of no member.
      "x_edits",
      "x_read_posts",
      "x_reads",
    ]);
  });

  // Accounts that earlier tests left past their time are deleted before each of these.
  beforeEach(async () => {
    await runRemovals(testEnv);
  });

  it("deletes every row, file, vector and agent state of the member, and leaves the id nowhere", async () => {
    const owner = await admin();
    const alice = await full("Alice");
    await everyTable(alice.id, alice.library);
    const bob = await full("Bob");
    // An invite Alice made, used by Bob: Bob's stays, without her id.
    await env.DB.prepare("UPDATE invites SET created_by = ? WHERE used_by = ?")
      .bind(alice.id, bob.id)
      .run();
    // Invitations she sent that nobody used, each with the address of a person who never joined:
    // one still open, one that expired, one she withdrew.
    const unused = [newId(), newId(), newId()];
    const day = 86_400_000;
    for (const [i, id] of unused.entries())
      await env.DB.prepare(
        `INSERT INTO invites (id, token_hash, email, sent_at, from_supply, created_at, expires_at, revoked_at, created_by)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      )
        .bind(
          id,
          `hash-${id}`,
          `never-joined-${id.toLowerCase()}@example.test`,
          Date.now(),
          Date.now() - 20 * day,
          Date.now() + (i === 1 ? -6 * day : 14 * day),
          i === 2 ? Date.now() : null,
          alice.id,
        )
        .run();
    const invitesNaming = async (ids: string[]) =>
      (
        await env.DB.prepare(
          `SELECT id FROM invites WHERE id IN (${ids.map(() => "?").join(", ")}) ORDER BY id`,
        )
          .bind(...ids)
          .all<{ id: string }>()
      ).results.map((row) => row.id);
    expect(await invitesNaming(unused)).toEqual([...unused].sort());
    await env.DB.prepare(
      "INSERT INTO job_runs (id, job, trigger, requested_by, status, queued_at) VALUES (?, 'push', 'admin', ?, 'ok', 1)",
    )
      .bind(newId(), alice.id)
      .run();

    // Before: she is in every table that holds a member's rows and in two that name an account,
    // in R2 under every prefix, in the index and in her Librarian.
    const held = await tablesHolding(alice.id);
    expect(Object.keys(held).sort()).toEqual([...MEMBER_TABLES, "users", "job_runs"].sort());
    expect(FILE_PREFIXES).toEqual(PREFIXES);
    expect((await filesOf(alice.id)).length).toBeGreaterThan(PREFIXES.length);
    expect(vectorsOf(alice.id).length).toBeGreaterThanOrEqual(5);
    expect((await librarianState(alice.id)).rows).toBeGreaterThan(0);
    const bobBefore = {
      rows: await everythingOf(bob.id),
      files: await filesOf(bob.id),
      vectors: vectorsOf(bob.id),
      librarian: await librarianState(bob.id),
    };

    await change(owner, "remove", alice.id);
    await due(alice.id);
    const counts = await runRemovals(testEnv);
    expect(counts).toMatchObject({ removed: 1, unfinished: 0 });
    expect(counts.rows).toBeGreaterThan(25);
    expect(counts.files).toBeGreaterThan(PREFIXES.length);

    // The member's id is nowhere but in the audit log's record of the removal.
    expect(await tablesHolding(alice.id)).toEqual({ admin_audit: 1 });
    expect(await filesOf(alice.id)).toEqual([]);
    expect(vectorsOf(alice.id)).toEqual([]);
    expect(await librarianState(alice.id)).toEqual({ rows: 0, keys: 0 });
    expect(await connector().userActive(alice.id)).toBe(false);
    expect(await connector().userGone(alice.id)).toBe(true);

    // The people she invited who never joined are not kept: their addresses went with her.
    expect(await invitesNaming(unused)).toEqual([]);
    expect(
      await env.DB.prepare("SELECT created_by FROM invites WHERE used_by = ?")
        .bind(bob.id)
        .first<{ created_by: string | null }>(),
    ).toEqual({ created_by: null });

    // Bob has everything he had.
    expect({
      rows: await everythingOf(bob.id),
      files: await filesOf(bob.id),
      vectors: vectorsOf(bob.id),
      librarian: await librarianState(bob.id),
    }).toEqual(bobBefore);
    expect((await call("/items", { cookie: bob.cookie })).status).toBe(200);

    // A second run finds nothing to do.
    expect(await runRemovals(testEnv)).toEqual({
      removed: 0,
      unfinished: 0,
      rows: 0,
      files: 0,
      vectors: 0,
    });
  });

  it("goes on in the next run when one run is not enough", async () => {
    const alice = await full("Alice");
    await post("/membership/leave", { name: "Alice" }, alice.cookie);
    await due(alice.id);
    let runs = 0;
    let unfinished = 0;
    for (;;) {
      const counts = await runRemovals(testEnv, Date.now(), 3);
      runs++;
      if (counts.removed) break;
      expect(counts).toMatchObject({ removed: 0, unfinished: 1 });
      // Shut all the while, half deleted or not.
      expect(await connector().userActive(alice.id)).toBe(false);
      unfinished++;
      if (runs > 200) throw new Error("the removal never finishes");
    }
    expect(unfinished).toBeGreaterThan(3);
    // She deleted her own account, so no admin's record names her: the id is nowhere.
    expect(await tablesHolding(alice.id)).toEqual({});
    expect(await filesOf(alice.id)).toEqual([]);
    expect(vectorsOf(alice.id)).toEqual([]);
    expect(await librarianState(alice.id)).toEqual({ rows: 0, keys: 0 });
  });

  it("goes on with the accounts behind one that cannot be deleted, and fails the run", async () => {
    const owner = await admin();
    const stuck = await createUser("Stuck");
    const behind = await createUser("Behind");
    await change(owner, "remove", stuck.id);
    await change(owner, "remove", behind.id);
    // The older one first, as the step takes them.
    await env.DB.prepare("UPDATE users SET removal_at = ? WHERE id = ?")
      .bind(Date.now() - 2000, stuck.id)
      .run();
    await due(behind.id);
    // Its Librarian holds another account's id, so it refuses to forget.
    await runInDurableObject(librarian(stuck.id), (_instance, state) =>
      state.storage.kv.put("userId", "someone-else"),
    );

    const failed = await runRemovals(testEnv).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(RemovalsFailed);
    expect((failed as RemovalsFailed).counts).toMatchObject({ removed: 1, unfinished: 1 });
    expect((failed as RemovalsFailed).message).toContain("1 of 2 accounts could not be deleted");
    // The one behind it is gone all the same, and the stuck one is as it was, still closed.
    expect(await account(behind.id)).toBeNull();
    expect(await account(stuck.id)).not.toBeNull();
    expect(await connector().userActive(stuck.id)).toBe(false);

    // Put right, the next run deletes it.
    await runInDurableObject(librarian(stuck.id), (_instance, state) =>
      state.storage.kv.put("userId", stuck.id),
    );
    expect(await runRemovals(testEnv)).toMatchObject({ removed: 1, unfinished: 0 });
    expect(await account(stuck.id)).toBeNull();
  });

  it("never touches an account that is open, paused, still within its 30 days, or an admin's", async () => {
    const owner = await admin();
    const open = await full("Open");
    const paused = await createUser("Paused");
    const leaving = await createUser("Leaving");
    await change(owner, "pause", paused.id);
    await change(owner, "remove", leaving.id);
    // An admin's account cannot be removed; one marked so by hand is still left alone.
    await env.DB.prepare("UPDATE users SET paused_at = 1, removal_at = 1 WHERE id = ?")
      .bind(owner.id)
      .run();
    const before = await everythingOf(open.id);

    expect(await runRemovals(testEnv)).toMatchObject({ removed: 0, unfinished: 0 });
    for (const id of [open.id, paused.id, leaving.id, owner.id])
      expect(await account(id), id).not.toBeNull();
    expect(await everythingOf(open.id)).toEqual(before);

    // Nor does the Librarian's object forget on anyone's word but the database's.
    for (const id of [open.id, paused.id, leaving.id])
      expect(await librarian(id).forget(id), id).toBe(false);
    expect((await librarianState(open.id)).rows).toBeGreaterThan(0);
    await env.DB.prepare("UPDATE users SET paused_at = NULL, removal_at = NULL WHERE id = ?")
      .bind(owner.id)
      .run();
  });
});
