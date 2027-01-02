/**
 * What an admin can do (decisions 179 and 241): choose the model behind every workload alias and
 * invite people. Settings apply to every account, are stored in D1 over the Worker's `WORKLOADS`
 * defaults, and are in use everywhere within `SETTINGS_TTL_MS`. Changing the embedding model
 * re-embeds every library.
 *
 * Every change is a function here that takes the admin as an `Actor` and writes its audit record
 * in the same batch (decision 762). One door calls them: the admin portal, through `AdminService`.
 * The API has no admin route (decision 871).
 */
import {
  applySettings,
  CallTimedOut,
  faultStatus,
  PROMPTS,
  settingOf,
  WORKLOAD_KIND,
  type Workload,
  WorkloadSetting,
} from "@library/ai";
import {
  AI_WORKLOADS,
  AiCatalogueModel,
  AiSetting,
  type AiSettings,
  type AiWorkload,
  type CreatedInvite,
  CreateInvite,
  EmailAddress,
  INVITE_FILTERS,
  INVITES_AT_ONCE,
  INVITES_PAGE,
  type Invite,
  type InvitedAddress,
  type InviteFilter,
  type PortalInvites,
  type PortalWays,
  type WebSearchTrial,
} from "@library/schema";
import { ADDRESS } from "@library/schema/logs";
import { z } from "zod";
import catalogueFile from "../config/models.json";
import { type Actor, auditRecord, type Condition, settingsBefore } from "./admin-audit";
import { agentKnows } from "./agent/metering";
import {
  effectiveConfig,
  forgetSettings,
  gatewayRunner,
  modelsFor,
  modelsWith,
  storedSettings,
  workloadConfig,
} from "./ai";
import { GOOGLE_SETTING, googleSignIn } from "./google";
import { WorkloadOff } from "./integrations/models";
import {
  allOf,
  INVITE_MS,
  inviteInsert,
  inviteLink,
  mailInvite,
  type NewInvite,
  whyNot,
} from "./invites";
import { trialGate } from "./ledger";
import { CONFIRMED, memberLimits, OPEN_INVITE, roomFor, unknownAddress } from "./limits";
import { reembedProgress, startReembed } from "./reembed";
import { newId, now, randomToken, sha256Hex } from "./util";

/** Whether a score's version, `<dataset>+<prompt>[/judge]`, names the prompt of today. */
export const measuredToday = (workload: Workload, version: string): boolean =>
  version.split("/")[0]?.split("+")[1] === PROMPTS[workload];

/**
 * The models the portal offers, each score marked when its prompt is not the one the app uses
 * today (#990).
 */
export const catalogue = z
  .object({ models: z.array(AiCatalogueModel) })
  .parse(catalogueFile)
  .models.map((model) =>
    model.scores
      ? {
          ...model,
          scores: Object.fromEntries(
            Object.entries(model.scores).map(([workload, score]) => [
              workload,
              measuredToday(workload as Workload, score.version)
                ? score
                : { ...score, older: true },
            ]),
          ),
        }
      : model,
  );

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
  if (setting.kind === "chat" && setting.chatEffort && workload !== "agent")
    return "only the Librarian's model has a level of its own for Chat";
  if (setting.kind === "chat" && setting.fallback === setting.model)
    return "the fallback must be another model";
  const base = workloadConfig(env);
  if (setting.kind === "embedding" && setting.dimensions !== base.embed.dimensions)
    return `the search index holds vectors of ${base.embed.dimensions} dimensions; this model's are ${setting.dimensions}`;
  return null;
}

/** What a trial's fault says of the model, in words of the app's own and never the provider's. */
function trialFault(error: unknown): string {
  const status = faultStatus(error);
  if (status === 401 || status === 403)
    return "the gateway may not use this model: look at its key or its terms";
  if (status === 402) return "the gateway has no credit for this model";
  if (status === 429) return "this model takes no more calls for the moment: try again later";
  if (status !== undefined && status >= 400 && status < 500)
    return "the gateway does not know this model, or it does not take what this feature sends";
  if (status !== undefined || error instanceof CallTimedOut)
    return "this model did not answer: try again later";
  return "this model answered with something this feature cannot use";
}

/**
 * Tries a setting before it is saved (decision 1804): one small call to its model, and to its
 * fallback, by the way the workload calls it. Null when they answer, else why not. For the
 * Librarian the harness is asked first whether it knows the name, which costs nothing: a name it
 * does not know would fail every run. A service that is switched off is not called, so its model
 * is saved untried.
 */
export async function trialProblem(
  env: Env,
  workload: Workload,
  setting: WorkloadSetting,
): Promise<string | null> {
  if (workload === "agent" && !(await agentKnows(env, setting.model)))
    return "the Librarian cannot run this model: its name is not one its harness knows";
  const config = applySettings(await effectiveConfig(env, { fresh: true }), {
    [workload]: setting,
  });
  try {
    await modelsWith(env, config, gatewayRunner(env, "upkeep"), trialGate(env.DB)).trial(workload);
    return null;
  } catch (error) {
    if (error instanceof WorkloadOff) return null;
    console.warn("A model's trial failed", {
      workload,
      model: setting.model,
      error: withoutSecrets(error instanceof Error ? error.message : String(error)),
    });
    return trialFault(error);
  }
}

/**
 * A change that was refused. The status says what kind of refusal it is (400 the input, 404 no
 * such thing, 409 it cannot be done now, 503 it could not be started); no route answers with it.
 */
export type Problem = { error: string; status: 400 | 404 | 409 | 503 };
/** Why an address was not invited, beside the sentence that says so. */
export type NotInvited = Problem & { why?: "known" | "full" };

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
  const problem =
    settingProblem(env, workload, setting) ?? (await trialProblem(env, workload, setting));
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
  // without its record. The words searched for are not in it: the log holds nothing that a person
  // typed (decision 800).
  await auditRecord(env.DB, actor, "websearch.try", trial.provider).run();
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

/** Where a change of model came from: the admin portal, or a bench run (decision 338). */
export type SettingSource =
  | { via: "admin" }
  | {
      via: "bench";
      runId: string;
      score: number;
      cases: number;
      datasetVersion: string;
      /** How it compared with the model in use, in the bench's words (#1051). */
      comparison?: string;
    };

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
  used_by_id: string | null;
  used_by_name: string | null;
  invited_by_id: string | null;
  invited_by_name: string | null;
  revoked_at: number | null;
};

const INVITE_ROWS = `SELECT i.id, i.note, i.email, i.sent_at, i.created_at, i.expires_at, i.used_at, i.revoked_at,
    u.id AS used_by_id, u.name AS used_by_name, s.id AS invited_by_id, s.name AS invited_by_name
  FROM invites i LEFT JOIN users u ON u.id = i.used_by LEFT JOIN users s ON s.id = i.created_by`;

function invite(row: InviteRow): Invite {
  return {
    id: row.id,
    note: row.note,
    email: row.email,
    sent: row.sent_at !== null,
    invitedBy: row.invited_by_name,
    invitedById: row.invited_by_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    usedBy: row.used_by_name,
    usedById: row.used_by_id,
    revoked: row.revoked_at !== null,
  };
}

/**
 * An invite as the admin sees it. A link back into an account (`recovery`, decision 813) is not
 * one: the admin neither sees who asked for a way back in nor can withdraw it. Nor is a link of
 * open sign-up (`signup`, decision 1254), which nobody sent.
 */
export async function inviteById(db: D1Database, id: string): Promise<Invite | null> {
  const row = await db
    .prepare(`${INVITE_ROWS} WHERE i.id = ? AND i.recovery = 0 AND i.signup = 0`)
    .bind(id)
    .first<InviteRow>();
  return row ? invite(row) : null;
}

/** What the list holds: the invites somebody sent. */
const LISTED = "i.recovery = 0 AND i.signup = 0";
const IN_STATE: Record<InviteFilter, string> = {
  every: "?1 > 0",
  open: "i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > ?1",
  used: "i.used_at IS NOT NULL AND ?1 > 0",
  expired: "i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at <= ?1",
  withdrawn: "i.used_at IS NULL AND i.revoked_at IS NOT NULL AND ?1 > 0",
};

/**
 * The invites somebody sent, newest first, a page at a time. Tokens are never stored, so no link
 * can be listed.
 */
export async function listInvites(
  db: D1Database,
  from = 0,
  state: InviteFilter = "every",
  at = now(),
): Promise<PortalInvites> {
  const skip = Number.isSafeInteger(from) && from > 0 ? from : 0;
  const where = `${LISTED} AND ${IN_STATE[INVITE_FILTERS.find((known) => known === state) ?? "every"]}`;
  const [total, { results }] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS n FROM invites i WHERE ${where}`)
      .bind(at)
      .first<{ n: number }>(),
    db
      .prepare(`${INVITE_ROWS} WHERE ${where} ORDER BY i.created_at DESC, i.id LIMIT ?2 OFFSET ?3`)
      .bind(at, INVITES_PAGE, skip)
      .all<InviteRow>(),
  ]);
  return { total: total?.n ?? 0, from: skip, invites: results.map(invite) };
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
): Promise<CreatedInvite | NotInvited> {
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
      ? {
          error: "This address already has an account or an open invite.",
          status: 409,
          why: "known",
        }
      : {
          error: `The ceiling of ${memberCeiling} members is reached, counting open invites. Raise it under Limits to invite more.`,
          status: 409,
          why: "full",
        };
  const mailed = email !== null && (await mailInvite(env, { ...made, email }, actor.name || null));
  // The message was not taken, so the admin is shown the link: a record never changes, so that
  // is a record of its own, written once the outcome is known.
  if (email !== null && !mailed) await auditRecord(env.DB, actor, "invite.unsent", made.id).run();
  const created = await inviteById(env.DB, made.id);
  return { invite: created as Invite, link: mailed ? null : inviteLink(env, made.token) };
}

/** What became of one address, in the few words a list of them is answered with. */
export function outcomeOf(address: string, made: CreatedInvite | NotInvited): InvitedAddress {
  if (!("error" in made))
    return { address, outcome: made.link === null ? "sent" : "link", link: made.link };
  return { address, outcome: made.why ?? "wrong", link: null };
}

/**
 * Invites several addresses with one note (#756), one after the other and each as `createInvite`
 * does, so that the ceiling holds for a list as it does for one.
 */
export async function createInvites(
  env: Env,
  actor: Actor,
  input: unknown,
): Promise<{ invited: InvitedAddress[] } | Problem> {
  const body = CreateInvites.safeParse(input);
  if (!body.success)
    return {
      error: `Give from one to ${INVITES_AT_ONCE} addresses, and a note of at most 200 characters.`,
      status: 400,
    };
  const { note } = body.data;
  const invited: InvitedAddress[] = [];
  const seen = new Set<string>();
  for (const typed of body.data.addresses) {
    const address = typed.trim();
    if (!address || seen.has(address.toLowerCase())) continue;
    seen.add(address.toLowerCase());
    const email = EmailAddress.safeParse(address);
    invited.push(
      email.success
        ? outcomeOf(
            address,
            await createInvite(env, actor, { email: email.data, ...(note ? { note } : {}) }),
          )
        : { address, outcome: "wrong", link: null },
    );
  }
  return { invited };
}
const CreateInvites = z.object({
  addresses: z.array(z.string().max(1000)).min(1).max(INVITES_AT_ONCE),
  note: z.string().trim().max(200).optional(),
});

/** An invite that can still be opened, by its id: not a link back in, nor one of open sign-up. */
const STILL_OPEN = `id = ? AND ${OPEN_INVITE} AND expires_at > ?`;

/**
 * Sends an open invite again (#756): the admin's own or a member's, with the name it came with.
 * The new link takes the old one's place only once the mail service took the message, so an invite
 * is never left without a link that works. An address that has an account gets the notice a
 * member's invitation to it got, whose link nobody holds.
 */
export async function resendInvite(env: Env, actor: Actor, id: string): Promise<Invite | Problem> {
  const at = now();
  const invite = await env.DB.prepare(
    `SELECT i.email, s.name AS sender, u.id IS NOT NULL AS member
     FROM invites i LEFT JOIN users s ON s.id = i.created_by
       LEFT JOIN users u ON u.email = i.email AND u.${CONFIRMED}
     WHERE i.id IN (SELECT id FROM invites WHERE ${STILL_OPEN})`,
  )
    .bind(id, at)
    .first<{ email: string | null; sender: string | null; member: number }>();
  if (!invite) return { error: "This invite is not open any more.", status: 404 };
  const { email } = invite;
  if (email === null)
    return { error: "This invite is a link without an address: make a new one.", status: 400 };
  const token = randomToken();
  const expiresAt = at + INVITE_MS;
  if (!(await mailInvite(env, { id, token, expiresAt, email }, invite.sender, !!invite.member)))
    return {
      error: "The message could not be sent just now. The invite and its link are as they were.",
      status: 503,
    };
  const [, renewed] = await env.DB.batch([
    auditRecord(
      env.DB,
      actor,
      "invite.resend",
      id,
      {
        beforeSql: {
          sql: "(SELECT json_object('expiresAt', expires_at) FROM invites WHERE id = ?)",
          binds: [id],
        },
        after: { expiresAt },
      },
      at,
      { sql: `EXISTS (SELECT 1 FROM invites WHERE ${STILL_OPEN})`, binds: [id, at] },
    ),
    env.DB.prepare(`UPDATE invites SET token_hash = ?, expires_at = ? WHERE ${STILL_OPEN}`).bind(
      await sha256Hex(token),
      expiresAt,
      id,
      at,
    ),
  ]);
  if (renewed?.meta.changes !== 1)
    return {
      error:
        "This invite was used or withdrawn in the meantime. A message went to its address all the same: the link in it opens nothing.",
      status: 409,
    };
  return (await inviteById(env.DB, id)) as Invite;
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
        sql: "EXISTS (SELECT 1 FROM invites WHERE id = ? AND recovery = 0 AND signup = 0 AND used_at IS NULL AND revoked_at IS NULL)",
        binds: [id],
      },
    ),
    db
      .prepare(
        "UPDATE invites SET revoked_at = ? WHERE id = ? AND recovery = 0 AND signup = 0 AND used_at IS NULL AND revoked_at IS NULL",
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

/** Whether a function's answer is a refusal. */
export const isProblem = (answer: unknown): answer is Problem =>
  typeof answer === "object" && answer !== null && "error" in answer && "status" in answer;
