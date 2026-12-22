/**
 * What an admin can do (decisions 179 and 241): choose the model behind every workload alias and
 * invite people. Settings apply to every account, are stored in D1 over the Worker's `WORKLOADS`
 * defaults, and are in use everywhere within `SETTINGS_TTL_MS`. Changing the embedding model
 * re-embeds every library.
 *
 * Every change is a function here that takes the admin as an `Actor` and writes its audit record
 * in the same batch (decision 762). Two doors call them: the admin portal, through `AdminService`,
 * and the web app's admin page, through the routes at the end of this file.
 */
import { settingOf, WORKLOAD_KIND, type Workload, WorkloadSetting } from "@library/ai";
import {
  AI_WORKLOADS,
  AiCatalogueModel,
  AiSetting,
  type AiSettings,
  type AiWorkload,
  type CreatedInvite,
  CreateInvite,
  type Invite,
  type InviteList,
  type PortalWays,
  type WebSearchTrial,
} from "@library/schema";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import catalogueFile from "../config/models.json";
import { type Actor, actorOf, auditRecord, type Condition, settingsBefore } from "./admin-audit";
import { ADDRESS, adminJobs } from "./admin-jobs";
import { effectiveConfig, forgetSettings, modelsFor, storedSettings, workloadConfig } from "./ai";
import type { AppEnv } from "./auth";
import { GOOGLE_SETTING, googleSignIn } from "./google";
import { allOf, inviteInsert, inviteLink, mailInvite, type NewInvite, whyNot } from "./invites";
import { memberLimits, roomFor, unknownAddress } from "./limits";
import { reembedProgress, startReembed } from "./reembed";
import { newId, now, randomToken } from "./util";

export const catalogue = z
  .object({ models: z.array(AiCatalogueModel) })
  .parse(catalogueFile).models;

/** Whether an account may change settings that apply to every account. */
export async function isAdmin(db: D1Database, userId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT admin FROM users WHERE id = ? AND paused_at IS NULL")
    .bind(userId)
    .first<{ admin: number }>();
  return row?.admin === 1;
}

/** Every workload's model in use and by default, and the models on offer. */
export async function aiSettings(env: Env): Promise<AiSettings> {
  const base = workloadConfig(env);
  const current = await effectiveConfig(env, { fresh: true });
  const stored = await storedSettings(env.DB);
  return {
    workloads: AI_WORKLOADS.map((workload) => {
      const changed = stored.get(workload);
      return {
        workload,
        kind: WORKLOAD_KIND[workload],
        current: settingOf(current, workload),
        default: settingOf(base, workload),
        changed: changed ? { at: changed.updatedAt, by: changed.updatedBy } : null,
      };
    }),
    catalogue,
    embedDimensions: base.embed.dimensions,
    reembed: await reembedProgress(env.DB),
  };
}

/** Whether two embedding settings write vectors that cannot be compared. */
function embeddingChanged(a: WorkloadSetting, b: WorkloadSetting): boolean {
  if (a.kind !== "embedding" || b.kind !== "embedding") return false;
  return a.model !== b.model || a.protocol !== b.protocol || a.dimensions !== b.dimensions;
}

const isAiWorkload = (name: string): name is AiWorkload =>
  (AI_WORKLOADS as readonly string[]).includes(name);

/**
 * Why a setting cannot be the workload's model, or null when it can. The bench's "Make default"
 * goes through the same check (decision 338).
 */
export function settingProblem(
  env: Env,
  workload: Workload,
  setting: WorkloadSetting,
): string | null {
  if (setting.kind !== WORKLOAD_KIND[workload])
    return `${workload} needs a ${WORKLOAD_KIND[workload]} model`;
  if (setting.kind === "chat" && setting.fallback && workload === "agent")
    return "the Librarian's model cannot have a fallback yet";
  if (setting.kind === "chat" && setting.fallback === setting.model)
    return "the fallback must be another model";
  const base = workloadConfig(env);
  if (setting.kind === "embedding" && setting.dimensions !== base.embed.dimensions)
    return `the search index holds vectors of ${base.embed.dimensions} dimensions; this model's are ${setting.dimensions}`;
  return null;
}

/** A change that was refused, with the status a route answers it with. */
export type Problem = { error: string; status: 400 | 404 | 409 | 503 };

/** Sets a workload's model. The input is an `AiSetting` of the workload's kind. */
export async function setModel(
  env: Env,
  actor: Actor,
  workload: string,
  input: unknown,
): Promise<{ ok: true } | Problem> {
  if (!isAiWorkload(workload)) return { error: "no such workload", status: 404 };
  const body = AiSetting.safeParse(input);
  if (!body.success) return { error: "invalid setting", status: 400 };
  const setting = WorkloadSetting.parse(body.data);
  const problem = settingProblem(env, workload, setting);
  if (problem) return { error: problem, status: 400 };
  await saveSetting(env, actor, workload, setting, { via: "admin" });
  return { ok: true };
}

/** Returns a workload to the model the Worker's configuration names. */
export async function resetModel(
  env: Env,
  actor: Actor,
  workload: string,
): Promise<{ ok: true } | Problem> {
  if (!isAiWorkload(workload)) return { error: "no such workload", status: 404 };
  await saveSetting(env, actor, workload, null, { via: "admin" });
  return { ok: true };
}

const KEY_LIKE = /[\w-]{20,}/g;

/**
 * A provider's error as the admin sees it. It says why a key was refused, which is what the trial
 * is for, so its words stay; an address (which can carry a key) and anything as long as a key do
 * not. No library's words can be in it: the query is the admin's own. The whole text is in the
 * Worker's log.
 */
export function withoutSecrets(text: string): string {
  return text.replace(ADDRESS, "[address]").replace(KEY_LIKE, "[key]").slice(0, 300);
}

/**
 * Makes one real web search with the provider in use, metered to the admin like any search, so
 * the admin can see that the provider's key in the gateway works.
 */
export async function tryWebSearch(
  env: Env,
  actor: Actor,
  input: unknown,
): Promise<WebSearchTrial | Problem> {
  const query = z.string().trim().min(2).max(300).safeParse(input);
  if (!query.success) return { error: "give a query of 2 to 300 characters", status: 400 };
  const config = await effectiveConfig(env, { fresh: true });
  const trial = { provider: config.websearch.model, query: query.data };
  // The search costs money, so it is recorded, and before it is made: a search never goes out
  // without its record. Its words are the admin's own.
  await auditRecord(env.DB, actor, "websearch.try", trial.provider, {
    after: { query: trial.query },
  }).run();
  try {
    const results = await (await modelsFor(env, actor.id)).webSearch(query.data, "standard", {
      limit: 3,
    });
    return {
      ...trial,
      ok: true,
      results: results.map((r) => ({ url: r.url, title: r.title })),
      error: null,
    };
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    console.warn("The web search trial failed", { provider: trial.provider, error: text });
    return { ...trial, ok: false, results: [], error: withoutSecrets(text) };
  }
}

/** Starts re-embedding again with the model in use, for a run that stopped. */
export async function restartReembed(env: Env, actor: Actor): Promise<void> {
  const config = await effectiveConfig(env, { fresh: true });
  // One write per library and a message each, so not one batch: recorded first, as asked for.
  await auditRecord(env.DB, actor, "reembed.restart", config.embed.model).run();
  await startReembed(env, config.embed.model);
}

/** Where a change of model came from: the admin page, or a bench run (decision 338). */
export type SettingSource =
  | { via: "admin" }
  | { via: "bench"; runId: string; score: number; cases: number; datasetVersion: string };

/**
 * Writes a workload's setting (null: back to the default) and records the change in
 * `ai_settings_changes` and in the audit log, with the setting before and after, who made it and
 * from where.
 */
export async function saveSetting(
  env: Env,
  actor: Actor,
  workload: Workload,
  setting: WorkloadSetting | null,
  source: SettingSource,
): Promise<void> {
  // What is stored now, or the default: read by the statements that record it, ahead of the change.
  // A stored row of the right kind that the app cannot read is recorded as it stands, because it
  // is what the change replaces.
  const beforeSql: Condition = {
    sql: `json(COALESCE((SELECT setting FROM ai_settings WHERE workload = ?
      AND CASE WHEN json_valid(setting) THEN json_extract(setting, '$.kind') = ? END), ?))`,
    binds: [
      workload,
      WORKLOAD_KIND[workload],
      JSON.stringify(settingOf(workloadConfig(env), workload)),
    ],
  };
  const at = Date.now();
  const write = setting
    ? env.DB.prepare(
        `INSERT INTO ai_settings (workload, setting, updated_by, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (workload) DO UPDATE SET setting = excluded.setting,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      ).bind(workload, JSON.stringify(setting), actor.id, at)
    : env.DB.prepare("DELETE FROM ai_settings WHERE workload = ?").bind(workload);
  const [recorded] = await env.DB.batch<{ before: string }>([
    env.DB.prepare(
      `INSERT INTO ai_settings_changes (id, workload, before, after, changed_by, source, created_at)
       VALUES (?, ?, ${beforeSql.sql}, ?, ?, ?, ?) RETURNING before`,
    ).bind(
      newId(),
      workload,
      ...beforeSql.binds,
      setting ? JSON.stringify(setting) : null,
      actor.id,
      JSON.stringify(source),
      at,
    ),
    auditRecord(
      env.DB,
      actor,
      setting ? "model.set" : "model.reset",
      workload,
      { beforeSql, after: setting },
      at,
    ),
    write,
  ]);
  forgetSettings();
  // A stored row the app could not read was not in use: the default was (`storedSettings`).
  const read = WorkloadSetting.safeParse(JSON.parse(recorded?.results[0]?.before ?? "null"));
  const before = read.success ? read.data : settingOf(workloadConfig(env), workload);
  const after = settingOf(await effectiveConfig(env, { fresh: true }), workload);
  if (embeddingChanged(before, after)) await startReembed(env, after.model);
}

type InviteRow = {
  id: string;
  note: string | null;
  email: string | null;
  sent_at: number | null;
  created_at: number;
  expires_at: number;
  used_at: number | null;
  used_by_name: string | null;
  invited_by_name: string | null;
  revoked_at: number | null;
};

const INVITE_ROWS = `SELECT i.id, i.note, i.email, i.sent_at, i.created_at, i.expires_at, i.used_at, i.revoked_at,
    u.name AS used_by_name, s.name AS invited_by_name
  FROM invites i LEFT JOIN users u ON u.id = i.used_by LEFT JOIN users s ON s.id = i.created_by`;

function invite(row: InviteRow): Invite {
  return {
    id: row.id,
    note: row.note,
    email: row.email,
    sent: row.sent_at !== null,
    invitedBy: row.invited_by_name,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    usedBy: row.used_by_name,
    revoked: row.revoked_at !== null,
  };
}

/**
 * An invite as the admin sees it. A link back into an account (`recovery`, decision 813) is not
 * one: the admin neither sees who asked for a way back in nor can withdraw it.
 */
export async function inviteById(db: D1Database, id: string): Promise<Invite | null> {
  const row = await db
    .prepare(`${INVITE_ROWS} WHERE i.id = ? AND i.recovery = 0`)
    .bind(id)
    .first<InviteRow>();
  return row ? invite(row) : null;
}

/** Every invite, newest first. Tokens are never stored, so no link can be listed. */
export async function listInvites(db: D1Database): Promise<InviteList> {
  const { results } = await db
    .prepare(`${INVITE_ROWS} WHERE i.recovery = 0 ORDER BY i.created_at DESC, i.id LIMIT 200`)
    .all<InviteRow>();
  return { invites: results.map(invite) };
}

/**
 * Makes a one-time invite. With an address it is e-mailed there, and the answer has no link: the
 * link exists only in the message, which is how the new account's address is known to be its
 * member's. Without one, or when the mail service does not take the message, the answer has the
 * link, the only time it exists: only the token's SHA-256 is stored. None is made once members
 * and open invites reach the ceiling, or for an address that has an account or an open invite.
 */
export async function createInvite(
  env: Env,
  actor: Actor,
  input: unknown,
): Promise<CreatedInvite | Problem> {
  const body = CreateInvite.safeParse(input ?? {});
  if (!body.success) return { error: "invalid invite", status: 400 };
  const at = now();
  const email = body.data.email ?? null;
  const { memberCeiling } = await memberLimits(env.DB);
  const made: NewInvite = {
    id: newId(),
    token: randomToken(),
    email,
    note: body.data.note || null,
    expiresAt: at + body.data.days * 86_400_000,
    by: actor.id,
    fromSupply: false,
  };
  const when = [roomFor(memberCeiling, at), ...(email ? [unknownAddress(email, at)] : [])];
  // The record first, while the conditions still hold: it is written only when the invite is.
  const [, inserted] = await env.DB.batch([
    auditRecord(
      env.DB,
      actor,
      "invite.create",
      made.id,
      // Neither the note nor the address: either may name a person, and a record is never
      // deleted (decision 800). `addressed` says what was asked for, an invite for an address
      // or a bare link: whether the message left is not known yet.
      { after: { expiresAt: made.expiresAt, addressed: email !== null } },
      at,
      allOf(when),
    ),
    await inviteInsert(env.DB, made, at, when),
  ]);
  if (inserted?.meta.changes !== 1)
    return (await whyNot(env.DB, email, at)) === "known"
      ? { error: "This address already has an account or an open invite.", status: 409 }
      : {
          error: `The ceiling of ${memberCeiling} members is reached, counting open invites. Raise it under Limits to invite more.`,
          status: 409,
        };
  const mailed = email !== null && (await mailInvite(env, { ...made, email }, actor.name || null));
  // The message was not taken, so the admin is shown the link: a record never changes, so that
  // is a record of its own, written once the outcome is known.
  if (email !== null && !mailed) await auditRecord(env.DB, actor, "invite.unsent", made.id).run();
  const created = await inviteById(env.DB, made.id);
  return { invite: created as Invite, link: mailed ? null : inviteLink(env, made.token) };
}

/** Withdraws an invite that has not been used yet. */
export async function revokeInvite(
  db: D1Database,
  actor: Actor,
  id: string,
): Promise<Invite | Problem> {
  const at = now();
  // One batch: the record is written only when this call is the one that withdraws the invite,
  // and first, while the invite is still unused.
  const [, withdrawn] = await db.batch([
    auditRecord(
      db,
      actor,
      "invite.revoke",
      id,
      { before: { revoked: false }, after: { revoked: true } },
      at,
      {
        sql: "EXISTS (SELECT 1 FROM invites WHERE id = ? AND recovery = 0 AND used_at IS NULL AND revoked_at IS NULL)",
        binds: [id],
      },
    ),
    db
      .prepare(
        "UPDATE invites SET revoked_at = ? WHERE id = ? AND recovery = 0 AND used_at IS NULL AND revoked_at IS NULL",
      )
      .bind(at, id),
  ]);
  const found = await inviteById(db, id);
  if (!found) return { error: "no such invite", status: 404 };
  if (withdrawn?.meta.changes !== 1 && found.usedAt !== null)
    return { error: "This invite has already been used.", status: 409 };
  return found;
}

/** How members sign in beside a passkey (decision 818). */
export async function portalWays(env: Env): Promise<PortalWays> {
  return { google: await googleSignIn(env) };
}

/**
 * Turns signing in with Google on or off. It can be turned on only where the Worker has a
 * Google client; turning it off is always possible. Sessions that are open stay open: an
 * account that should be shut is paused.
 */
export async function setGoogle(
  env: Env,
  actor: Actor,
  on: boolean,
): Promise<PortalWays | Problem> {
  if (on && (await googleSignIn(env)) === "unset")
    return {
      error:
        "This environment has no Google client yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET as GitHub secrets and deploy; then it can be turned on.",
      status: 409,
    };
  const at = now();
  await env.DB.batch([
    auditRecord(
      env.DB,
      actor,
      "ways.google",
      null,
      {
        beforeSql: settingsBefore({ on: { key: GOOGLE_SETTING, unset: false } }),
        after: { on },
      },
      at,
    ),
    env.DB.prepare(
      `INSERT INTO portal_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(GOOGLE_SETTING, on ? "1" : "0", at),
  ]);
  return portalWays(env);
}

// The web app's admin page reaches the same functions through these routes, until the page goes
// (decision 778).
const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  if (!(await isAdmin(c.env.DB, c.var.userId))) return c.json({ error: "admins only" }, 403);
  await next();
});
const appActor = (c: { env: Env; var: { userId: string } }) =>
  actorOf(c.env.DB, c.var.userId, "app");
/** Whether a function's answer is a refusal. */
export const isProblem = (answer: unknown): answer is Problem =>
  typeof answer === "object" && answer !== null && "error" in answer && "status" in answer;

export const admin = new Hono<AppEnv>();
admin.use("*", requireAdmin);
admin.route("/jobs", adminJobs);

admin.get("/ai", async (c) => c.json(await aiSettings(c.env)));

admin.put("/ai/:workload", async (c) => {
  const body: unknown = await c.req.json().catch(() => null);
  const done = await setModel(c.env, await appActor(c), c.req.param("workload"), body);
  if (isProblem(done)) return c.json({ error: done.error }, done.status);
  return c.json(await aiSettings(c.env));
});

admin.delete("/ai/:workload", async (c) => {
  const done = await resetModel(c.env, await appActor(c), c.req.param("workload"));
  if (isProblem(done)) return c.json({ error: done.error }, done.status);
  return c.json(await aiSettings(c.env));
});

admin.post("/ai/websearch/try", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { query?: unknown } | null;
  const trial = await tryWebSearch(c.env, await appActor(c), body?.query);
  if (isProblem(trial)) return c.json({ error: trial.error }, trial.status);
  return c.json(trial);
});

admin.post("/ai/reembed", async (c) => {
  await restartReembed(c.env, await appActor(c));
  return c.json(await aiSettings(c.env));
});

admin.get("/invites", async (c) => c.json(await listInvites(c.env.DB)));

admin.post("/invites", async (c) => {
  const body: unknown = await c.req.json().catch(() => ({}));
  const created = await createInvite(c.env, await appActor(c), body);
  if (isProblem(created)) return c.json({ error: created.error }, created.status);
  return c.json(created, 201);
});

admin.delete("/invites/:id", async (c) => {
  const found = await revokeInvite(c.env.DB, await appActor(c), c.req.param("id"));
  if (isProblem(found)) return c.json({ error: found.error }, found.status);
  return c.json(found);
});
