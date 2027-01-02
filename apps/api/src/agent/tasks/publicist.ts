/** The Publicist's runs: pitches, the Librarian's check of one, and a starter draft. */

import type { Draft } from "@library/schema";
import { restingNow } from "../../fair-use";
import { Members } from "../../membership";
import {
  describeSource,
  MATERIAL_WINDOW_MS,
  PublicistActions,
  pitchQuota,
  pitchRefs,
  publishableItemSql,
  resolveSources,
  sourceProblem,
  WritingDesk,
} from "../../publicist";
import { registerOf } from "../../store/database";
import { newId, now } from "../../util";
import type { TaskHost } from "../host";
import { FORMAT_RULES } from "../publicist";
import type { RunReceipt } from "../runtime";

/** Recent highlights a pitch run is shown. */
const MATERIAL_PER_RUN = 40;
const DAY = 24 * 3600_000;

/** When the Publicist last looked for pitches: the next look needs material newer than this. */
const PITCHES_AT = "pitches:at";

/**
 * Makes the account due for pitches at the next tick, for a run that failed: its material counts
 * as not looked at (decision 1811).
 */
export async function pitchesAgain(
  host: Pick<TaskHost, "env" | "userId" | "kv">,
  pending: string | null,
): Promise<void> {
  if (pending) host.kv.put(PITCHES_AT, (JSON.parse(pending) as LookedBefore).pitchesAt);
  await registerOf(host.env().DB)
    .prepare("UPDATE users SET publicist_pitch_at = ? WHERE id = ?")
    .bind(now(), host.userId())
    .run();
}

/** What a pitch run that failed needs to be started again (decision 1811). */
interface LookedBefore {
  pitchesAt: number;
}

/**
 * The Publicist looks for pitches (decision 51): as many as the last week's reading and
 * highlighting earns, from publishable material only. A quiet week earns none, and no model is
 * asked. The next look is a day later, and only once there is a highlight or a note newer than the
 * last one: fewer pitches than the week earned was its judgement of the same material (decision
 * 1826). `always` is an admin's "Run now".
 */
export async function pitches(
  host: TaskHost,
  operationId: string,
  always = false,
): Promise<RunReceipt> {
  const env = host.env();
  const userId = host.userId();
  const at = now();
  await registerOf(env.DB)
    .prepare("UPDATE users SET publicist_pitch_at = ? WHERE id = ?")
    .bind(at + DAY, userId)
    .run();
  const membership = await new Members(env.DB, userId).get();
  const quota = await pitchQuota(env.DB, userId, membership.settings.publicist, at);
  if (quota.earned === 0)
    return {
      runId: "",
      status: "skipped",
      reason: "quiet period: the last seven days' reading and highlighting earn no pitch",
    };
  if (!(await host.admits("pitches")))
    return { runId: "", status: "skipped", reason: "fair use: pitches wait" };
  if (quota.remaining === 0)
    return { runId: "", status: "skipped", reason: "this week's pitches are written" };
  const looked = host.kv.get<number>(PITCHES_AT) ?? 0;
  if (!always && !(await newToPublishSince(env.DB, userId, looked)))
    return { runId: "", status: "skipped", reason: "nothing new since the last look" };
  const since = at - MATERIAL_WINDOW_MS;
  const [highlights, notes] = await Promise.all([
    env.DB.prepare(
      `SELECT h.id, h.quote, h.item_id, COALESCE(NULLIF(TRIM(i.title), ''), i.url) AS title, n.id AS note_id, n.body AS note
       FROM highlights h JOIN items i ON i.id = h.item_id
       LEFT JOIN notes n ON n.target_type = 'highlight' AND n.target_id = h.id AND n.deleted_at IS NULL
       WHERE h.user_id = ? AND h.deleted_at IS NULL AND h.created_at > ? AND ${publishableItemSql("i")} AND i.do_not_process = 0
       ORDER BY h.created_at DESC LIMIT ?`,
    )
      .bind(userId, since, MATERIAL_PER_RUN)
      .all<{
        id: string;
        quote: string;
        item_id: string;
        title: string;
        note_id: string | null;
        note: string | null;
      }>(),
    env.DB.prepare(
      `SELECT n.id, n.body, n.item_id, COALESCE(NULLIF(TRIM(i.title), ''), i.url) AS title
       FROM notes n JOIN items i ON i.id = n.item_id
       WHERE n.user_id = ? AND n.target_type = 'item' AND n.deleted_at IS NULL AND n.created_at > ? AND ${publishableItemSql("i")} AND i.do_not_process = 0
       ORDER BY n.created_at DESC LIMIT 20`,
    )
      .bind(userId, since)
      .all<{ id: string; body: string; item_id: string; title: string }>(),
  ]);
  if (!highlights.results.length && !notes.results.length)
    return { runId: "", status: "skipped", reason: "nothing recent may be published" };
  const material = [
    ...highlights.results.flatMap((h) => [
      `- [highlight:${h.id}] "${h.quote.slice(0, 600)}" (in “${h.title}” [item:${h.item_id}])`,
      ...(h.note_id
        ? [`  [note:${h.note_id}] the owner's note on it: "${h.note?.slice(0, 600)}"`]
        : []),
    ]),
    ...notes.results.map(
      (n) =>
        `- [note:${n.id}] the owner's note on “${n.title}” [item:${n.item_id}]: "${n.body.slice(0, 600)}"`,
    ),
  ].join("\n");
  const submitted = host.submit(
    "pitches",
    operationId,
    `The owner's recent highlights and notes:\n${material}\n\nThis week's reading earns ${quota.remaining} more pitch${
      quota.remaining === 1 ? "" : "es"
    } at most. Look for pieces the owner could write: a point their highlights support, a disagreement between sources, a pattern across what they read, an opinion their notes already hold. Read items or search the library when it helps. Call propose_pitch for each pitch worth writing, up to that number, and fewer if the material does not support more. Use only the formats Membership allows, and skip topics already published or pitched.`,
    { pending: JSON.stringify({ pitchesAt: looked } satisfies LookedBefore) },
  );
  // Set before the run can end, which puts it back when it fails (`pitchesAgain`).
  host.kv.put(PITCHES_AT, at);
  const unseen = () => host.kv.put(PITCHES_AT, looked);
  const receipt = await submitted.catch((error) => {
    unseen();
    throw error;
  });
  // Only a run that was handed to the model has looked.
  if (receipt.status !== "submitted") unseen();
  return receipt;
}

/** Whether the owner made a highlight or a note after `since` on something they may publish on. */
async function newToPublishSince(db: D1Database, userId: string, since: number): Promise<boolean> {
  const may = `${publishableItemSql("i")} AND i.deleted_at IS NULL AND i.do_not_process = 0`;
  const row = await db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM highlights h JOIN items i ON i.id = h.item_id
           WHERE h.user_id = ?1 AND h.deleted_at IS NULL AND h.created_at > ?2 AND ${may})
         OR EXISTS (SELECT 1 FROM notes n JOIN items i ON i.id = n.item_id
           WHERE n.user_id = ?1 AND n.deleted_at IS NULL AND n.created_at > ?2 AND ${may}) AS found`,
    )
    .bind(userId, since)
    .first<{ found: number }>();
  return row?.found === 1;
}

/**
 * The Librarian's grounding check of a pitch (decision 45). A claim without a source, or a
 * pitch using material that may not be published, is withheld without asking the model; the
 * rest are checked claim by claim against what they cite.
 */
export async function ground(
  host: TaskHost,
  operationId: string,
  pitchId: string,
): Promise<RunReceipt> {
  const env = host.env();
  const userId = host.userId();
  const pitch = await new WritingDesk(env.DB, userId).storedPitch(pitchId);
  if (pitch?.state !== "checking")
    return { runId: "", status: "skipped", reason: "the pitch is not waiting for a check" };
  const sources = await resolveSources(env.DB, userId, pitchRefs(pitch));
  const problem =
    sourceProblem(pitchRefs(pitch), sources) ??
    (pitch.claims.some((c) => !c.refs.length) ? "a claim cites no source" : null);
  if (problem) {
    const result = await new PublicistActions(env.DB, userId).recordCheck(
      pitch,
      [],
      `Withheld without a check: ${problem}.`,
    );
    return { runId: "id" in result ? result.activityId : "", status: "done", reason: problem };
  }
  if (!(await host.admits("grounding")))
    return { runId: "", status: "skipped", reason: "fair use: pitches wait" };
  const claims = pitch.claims
    .map(
      (claim, i) =>
        `Claim ${i + 1}: ${claim.text}\nIt cites:\n${claim.refs
          .map((r) => {
            const source = sources.get(`${r.type}:${r.id}`);
            return source ? describeSource(source) : `[${r.type}:${r.id}] (not found)`;
          })
          .join("\n")}`,
    )
    .join("\n\n");
  return host.submit(
    "grounding",
    operationId,
    `Check this pitch before the owner sees it.\n\nAngle: ${pitch.angle}\nWhy now: ${pitch.whyNow}\n\n${claims}\n\nRead any cited item with read_item (a long one goes on: ask for the next part with offset), then call record_grounding with a verdict for each of the ${pitch.claims.length} claims.`,
    { pitchId },
  );
}

export async function draft(
  host: TaskHost,
  userId: string,
  pitchId: string,
): Promise<Draft | { refused: string } | { failed: string }> {
  const env = host.env();
  const desk = new WritingDesk(env.DB, userId);
  const shown = await desk.pitch(pitchId);
  if (!shown) return { failed: "no such pitch" };
  const existing = await desk.draftOfPitch(pitchId);
  if (existing) return existing;
  if (!(await host.admits("draft"))) return { refused: restingNow() };
  const material = [...shown.support, ...shown.claims.flatMap((c) => c.sources)];
  const seen = new Set<string>();
  const sources = material
    .filter((s) => !seen.has(`${s.type}:${s.id}`) && seen.add(`${s.type}:${s.id}`))
    .map(describeSource)
    .join("\n");
  const operationId = `draft:${pitchId}:${newId()}`;
  const { runId } = await host.submit(
    "draft",
    operationId,
    `The owner asked for a starter draft of this pitch.\n\nAngle: ${shown.angle}\nWhy now: ${shown.whyNow}\nTopic: ${shown.topic}\nFormat: ${FORMAT_RULES[shown.format]}\n\nClaims, checked by the Librarian:\n${shown.claims
      .map(
        (c, i) => `${i + 1}. ${c.text} (${c.sources.map((s) => `[${s.type}:${s.id}]`).join(" ")})`,
      )
      .join(
        "\n",
      )}\n\nMaterial:\n${sources}\n\nWrite the draft in that format. Put a citation mark such as [highlight:<id>] or [item:<id>] right after every factual claim, citing only the material above. Quotation marks are for words that stand in the source you cite beside them, exactly as they stand there. Keep what sources say apart from what the owner thinks: the owner's views come from their notes, cited as [note:<id>]; where their view is missing, leave a line starting "Your take:" for them to fill in. Then save it with write_draft.`,
    { pitchId },
  );
  const run = host.sessionOf(runId);
  await host.harness.session(run).wait(operationId);
  return (
    (await desk.draftOfPitch(pitchId)) ?? {
      failed: "The Publicist did not write a draft just now. Try again later.",
    }
  );
}
