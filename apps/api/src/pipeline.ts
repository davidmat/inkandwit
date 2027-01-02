/**
 * Ingestion pipeline stages (docs/architecture.md, "Capture and ingestion flow"). Each stage is a
 * queue message, is idempotent, and is retried by the queue. When a stage has failed on its last
 * attempt the item is marked failed and keeps whatever earlier stages produced.
 */

import { admits, type BudgetLevel, BudgetRefused } from "@library/ai";
import { FetchError } from "@library/schema/fetch";
import { keepDeadLetters } from "./again";
import { agentRuntime } from "./agent/runtime";
import { effectiveConfig, gatewayRunner, modelsFor, modelsWith } from "./ai";
import { clearPassing } from "./body-transcripts";
import { indexNote } from "./connect";
import { fairUseLevel } from "./fair-use";
import { fetchFile } from "./file-fetch";
import { keepFeedText } from "./from-feed";
import { Highlights } from "./highlights";
import { integrationOn } from "./integrations/gateway";
import { xApiFor } from "./integrations/x-api";
import { Ledger } from "./ledger";
import { Library, STAGE_LEASE_MS, type Stage } from "./library";
import { visualPassItem } from "./media";
import { giveUpDescription, waitsToBeWatched } from "./media-captures";
import { accountKept, accountOpen, accountOpenIn } from "./members";
import { fetchPage } from "./page-fetch";
import { type CheckMessage, Periodicals, sourceIo } from "./periodicals";
import { isMistake, OUR_FAULT, reasonOf, StageSkipped, stageFault, TryLater } from "./reasons";
import { dropReembed, type ReembedMessage, recoverStalledReembeds, reembedBatch } from "./reembed";
import { mediaStage, pictureStage } from "./stages/body";
import { connectStage } from "./stages/connect";
import { enrichStage } from "./stages/enrich";
import { extractStage } from "./stages/extract";
import { enrichWhenHeard, sendEnrich } from "./stages/send";
import { snapshotStage } from "./stages/snapshot";
import { transcribeStage } from "./stages/transcribe";
import type { StageDeps } from "./stages/types";
import { NoRoom } from "./storage";
import { registerOf } from "./store/database";
import { type MoveMessage, moveStep } from "./store/moves";
import { isClosed } from "./store/moving";
import { memberEnv } from "./store/remote";
import { MoreToWatch } from "./watched";
import { unfetched } from "./what-came";

// What stood here before the stages had files of their own (#1075), for those who import it here.
export { fetchFile } from "./file-fetch";
export { X_POST_UNAVAILABLE } from "./integrations/x-capture";
export {
  blockedMessage,
  fetchPage,
  MIN_FETCHED_TEXT,
  type Page,
  type Unrendered,
} from "./page-fetch";
export { meteredRepair, repairText } from "./stages/extract";
export { queueBodyWork, queueVisualPass, sendTranscribe } from "./stages/send";
export { incomingKey, snapshotKey } from "./stages/snapshot";
export type { StageDeps } from "./stages/types";

/**
 * A pipeline queue message. Item stages carry the item; connect carries the new highlight; index
 * (re)embeds a note for search and has no job row, since an upsert is idempotent; check checks a
 * feed source, which keeps its own state.
 */
export type PipelineMessage = Work & {
  /** How often this was tried again after the queue gave it up (`again.ts`); left out at first. */
  again?: number;
};

type Work =
  | { stage: "snapshot" | "extract" | "transcribe" | "enrich"; userId: string; itemId: string }
  | { stage: "visual"; userId: string; itemId: string; requested: boolean }
  /** The transcript of one video or recording in the item's body, named by its address. */
  | { stage: "media"; userId: string; itemId: string; src: string; requested: boolean }
  /** What one figure in the item's body shows; `picture` names it (`pictureTarget`). */
  | { stage: "picture"; userId: string; itemId: string; picture: string }
  | { stage: "connect"; userId: string; itemId: string; highlightId: string }
  | { stage: "index"; userId: string; noteId: string }
  /** The Librarian's grounding check of a new pitch (decision 45); `check` counts the tries. */
  | { stage: "ground"; userId: string; pitchId: string; check: number }
  /** One batch of re-embedding an account after the embedding model changed (decision 179). */
  | ReembedMessage
  /** A part of the move of a library into its member's store (`store/moves.ts`, #560). */
  | MoveMessage
  | CheckMessage;

/** The job of a message about an item (`Stage` in library.ts). */
function jobOf(
  message: Extract<PipelineMessage, { itemId: string; stage: Stage | "media" | "picture" }>,
): {
  stage: Stage;
  target: string;
} {
  if (message.stage === "media") return { stage: "transcribe", target: message.src };
  if (message.stage === "picture") return { stage: "visual", target: message.picture };
  return {
    stage: message.stage,
    target: message.stage === "connect" ? message.highlightId : "",
  };
}

/** Must match max_retries of the queue consumer in wrangler.jsonc. */
export const MAX_ATTEMPTS = 6;

/** A stage tried again after an outage is not tried for as long: the next time is hours away. */
const ATTEMPTS_AGAIN = 2;

export function defaultDeps(env: Env): StageDeps {
  return {
    fetchPage: (url, unrendered) => fetchPage(env, url, fetch, unrendered),
    fetchFile,
    xApi: xApiFor(env),
    runner: (userId) => gatewayRunner(env, userId),
  };
}

function messageUser(message: PipelineMessage): string {
  return message.userId;
}

/** How long a delivery that found its stage busy waits: until the holder's lease has run out. */
export const BUSY_RETRY_SECONDS = STAGE_LEASE_MS / 1000 + 60;

/** Another delivery is running this stage; the message is retried later without counting a failure. */
export class StageBusy extends Error {}

/**
 * Runs one stage. `last` says no other try follows: what is less than the page but something is
 * kept only then (#1079).
 */
export async function runStage(
  env: Env,
  message: PipelineMessage,
  deps: StageDeps,
  last = true,
): Promise<void> {
  // A move is no stage of a library: `handleBatch` gives it to the mover before it comes here.
  if (message.stage === "move") return;
  if (message.stage === "reembed") {
    // The admin's change of embedding model reaches a paused library too, or its search would
    // find nothing once it is resumed. An account that is being deleted is left out, and its
    // run is dropped so the change is not held up by it.
    const register = registerOf(env.DB);
    if (!(await accountKept(register, message.userId))) {
      await dropReembed(register, message.userId);
      return;
    }
  } else if (!(await accountOpen(env.DB, message.userId))) {
    // Nothing else runs for a paused account, or for one that is gone. What waited stays as it
    // is: after a resume the sweep for stalled jobs queues it again.
    return;
  }
  if (message.stage === "check") {
    await new Periodicals(env.DB, message.userId).check(
      message.sourceId,
      sourceIo(deps.fetchSource),
      message.asked,
    );
    return;
  }
  const library = new Library(env.DB, message.userId);
  const runner = (deps.runner ?? ((userId: string) => gatewayRunner(env, userId)))(message.userId);
  if (message.stage === "reembed") {
    // Read the settings afresh: the run must embed with the model it was started for.
    const config = await effectiveConfig(env, { fresh: true });
    // The admin's change, not the member's work: booked to them, and never refused (decision 840).
    const ledger = new Ledger(env.DB, message.userId, { exempt: true });
    await reembedBatch(env, modelsWith(env, config, runner, ledger), message, config.embed.model);
    return;
  }
  const models = await modelsFor(env, message.userId, runner);
  if (message.stage === "index") {
    await indexNote(env.DB, env.VECTORS, models, message.userId, message.noteId);
    return;
  }
  if (message.stage === "ground") {
    await agentRuntime(env).run(
      message.userId,
      { kind: "grounding", pitchId: message.pitchId },
      `grounding:${message.pitchId}:${message.check}`,
    );
    return;
  }
  const item = await library.getItem(message.itemId);
  if (!item) return; // deleted since it was queued, or not this user's

  // Past twice its allowance an account rests: the summary of a new save waits, queued and not
  // counted as a try, until the month turns or the admin raises the allowance (decision 840).
  // The sweep for stalled jobs queues it again then.
  const resting =
    (message.stage === "enrich" || message.stage === "extract") &&
    (await fairUseLevel(env.DB, message.userId)) === "resting";
  if (resting && message.stage === "enrich") return;

  const job = jobOf(message);
  const claim = await library.claim(item.id, job.stage, job.target);
  if (claim === "busy") throw new StageBusy(`${message.stage} is already running for ${item.id}`);

  if (message.stage === "enrich") {
    await enrichStage(env, library, models, item, claim);
    return;
  }
  if (message.stage === "transcribe") {
    await transcribeStage(env, library, models, item, claim, deps);
    return;
  }
  if (message.stage === "media") {
    await mediaStage(env, library, models, item, message, claim, deps);
    return;
  }
  if (message.stage === "picture") {
    await pictureStage(env, library, models, item, message, claim, deps);
    return;
  }
  if (message.stage === "visual") {
    if (claim === "claimed")
      await visualPassItem(env.DB, library, models, item.id, message.requested);
    return;
  }
  if (message.stage === "connect") {
    await connectStage(env, library, models, item, message, claim, last);
    return;
  }

  if (message.stage === "snapshot") {
    await snapshotStage(env, library, item, claim, deps, last);
    return;
  }
  await extractStage(env, library, models, item, claim, deps, resting);
}

/** How long a stage waits for a library that is being moved before it looks again. */
export const MOVING_WAIT_SECONDS = 60;

const triesOf = (body: PipelineMessage) => (body.again ? ATTEMPTS_AGAIN : MAX_ATTEMPTS);

/** The longest a stage waits because a site asked it to, in seconds: a stage waits less than its lease. */
const MAX_ASKED_WAIT = STAGE_LEASE_MS / 1000 - 60;

/** The stages that watch or listen: one call of theirs may take minutes. */
const SLOW_STAGES: ReadonlySet<string> = new Set(["transcribe", "media", "visual"]);

/**
 * Hands what watches or listens on to a queue of its own, and answers the rest (decision 1987). A
 * batch is handled one message after another, and Cloudflare looks whether more consumers are
 * needed only when one has ended, so a long video held up every save behind it (#1280). It is done
 * here and not where a message is sent, so that no sender has to know, and what waited in the
 * first queue before there was a second is handed on too.
 */
export async function passSlow<T extends { stage: string }>(
  messages: readonly Message<T>[],
  env: Pick<Env, "SLOW">,
): Promise<Message<T>[]> {
  const rest: Message<T>[] = [];
  for (const message of messages) {
    if (!SLOW_STAGES.has(message.body.stage)) {
      rest.push(message);
      continue;
    }
    try {
      await env.SLOW.send(message.body);
      message.ack();
    } catch (error) {
      // The other queue takes nothing just now: it is done here, as it was before.
      console.error("the slow queue took no message", message.body.stage, (error as Error).message);
      rest.push(message);
    }
  }
  return rest;
}

export async function handleBatch(
  batch: MessageBatch<PipelineMessage>,
  shared: Env,
  deps = defaultDeps(shared),
) {
  for (const message of batch.messages) {
    // A stage works where the member's library is (decision 1006): `env.DB` is the shared
    // database, or the member's store once the library is their own.
    let env = shared;
    try {
      if (message.body.stage === "move") {
        // The mover works on the database and the store both, whatever the member's flag says,
        // and keeps how far it got in its own row: it sends itself again.
        await moveStep(shared, message.body.userId);
        message.ack();
        continue;
      }
      env = await memberEnv(shared, messageUser(message.body));
      if (isClosed(env.DB)) {
        // The library is being moved into its store (#560): the stage waits, and this is no
        // try. The message is sent anew and this one acknowledged, which is safe because any
        // message may arrive twice; its job, if it has one, stays as it is.
        // Should the queue not take it, this delivery stays and comes again: that is one of
        // its tries, and still better than a stage run on a closed library.
        try {
          await shared.INGEST.send(message.body, { delaySeconds: MOVING_WAIT_SECONDS });
          message.ack();
        } catch {
          message.retry({ delaySeconds: MOVING_WAIT_SECONDS });
        }
        continue;
      }
      await runStage(env, message.body, deps, message.attempts >= triesOf(message.body));
      message.ack();
    } catch (thrown) {
      // A body that stopped while it was read fails as the fetch that began it would have.
      const error = thrown instanceof FetchError ? unfetched("", thrown) : thrown;
      if (error instanceof StageBusy) {
        // Another delivery holds the stage. Look again once its lease has run out: retrying
        // sooner would use up the queue's retries while a consumer that died still holds it,
        // and the stage would then never run again.
        message.retry({ delaySeconds: BUSY_RETRY_SECONDS });
        continue;
      }
      // A library with no room for a file will have none on the next try either (decision 870).
      const lasting = error instanceof StageSkipped || error instanceof NoRoom;
      const final = lasting || message.attempts >= triesOf(message.body);
      const body = message.body;
      if (
        body.stage === "index" ||
        body.stage === "check" ||
        body.stage === "ground" ||
        body.stage === "reembed" ||
        body.stage === "move"
      ) {
        // One sent again after an outage has fewer tries than the queue gives: it is kept here.
        if (final && body.again) await keepDeadLetters(shared.DB, [message]);
        // After its last try the queue moves it to the dead-letter queue, which keeps it.
        else message.retry({ delaySeconds: 10 * 2 ** (message.attempts - 1) });
        continue;
      }
      const library = new Library(env.DB, messageUser(body));
      const { stage, target } = jobOf(body);
      const reason = reasonOf(error, stage);
      if (error instanceof MoreToWatch) {
        // What was watched is kept, so this was no failed try. Should the queue not take the new
        // message, this delivery comes again and goes on by itself.
        await library.releaseWaiting(body.itemId, stage, target);
        try {
          await env.INGEST.send(body);
          message.ack();
        } catch {
          message.retry();
        }
        continue;
      }
      if (error instanceof BudgetRefused) {
        // The account came to rest while the stage ran (a transcript's model call, or the
        // allowance reached between the look and the call), or the admin has the service the
        // call belongs to switched off (decision 844). The stage waits as a resting account's
        // summary does: queued, with this try not counted.
        await library.releaseWaiting(body.itemId, stage, target);
        // A summary does not wait for that long: it is written now, and again with the transcript.
        // A video's or an episode's still waits for its own.
        if (body.stage === "media") {
          const own = await library.jobStatus(body.itemId, "transcribe");
          const waits = own === "queued" || own === "running";
          if (!waits && (await library.jobStatus(body.itemId, "enrich")) === "queued")
            await sendEnrich(env, body.userId, body.itemId);
        }
        message.ack();
        continue;
      }
      // What was not written for the member is for the log alone (decision 1872).
      if (reason !== (error as Error)?.message)
        console.error(
          `Stage ${stage} failed${final ? "" : ", to try again"}: ${(isMistake(error) && (error as Error).stack) || String(error)}`,
        );
      if (final) {
        // Not when its item was moved to Deleted meanwhile: the stage waits, and nothing follows.
        if (await library.recordFailure(body.itemId, stage, reason, target, !lasting)) {
          if (isMistake(error)) stageFault(stage);
          await insteadOfPage(env, library, body.itemId, stage);
          // Without a transcript the item is still enriched from what its page said.
          if (body.stage === "transcribe") await sendEnrich(env, body.userId, body.itemId);
          if (body.stage === "media") await giveUpTranscript(env, library, body.itemId, target);
          if (body.stage === "picture") await enrichWhenHeard(env, library, body.itemId);
        }
        message.ack();
      } else {
        await library.releaseAfterError(body.itemId, stage, reason, target);
        // A site that says when to come back is left alone until then, within what a stage may
        // wait before the sweep takes it for stalled.
        const asked = error instanceof TryLater ? error.seconds : 0;
        message.retry({
          delaySeconds: Math.max(10 * 2 ** (message.attempts - 1), Math.min(asked, MAX_ASKED_WAIT)),
        });
      }
    }
  }
}

/**
 * What follows a page that could not be read, when the item came from Feeds: the feed's own text,
 * where it carries the whole article (#1155). Nothing here may keep the failure from standing.
 */
async function insteadOfPage(
  env: Pick<Env, "DB" | "SNAPSHOTS" | "INGEST">,
  library: Library,
  itemId: string,
  stage: Stage,
): Promise<void> {
  if (stage !== "snapshot" && stage !== "extract") return;
  try {
    await keepFeedText(env, library, itemId);
  } catch (error) {
    console.error("The feed's text could not be kept for a page that failed", error);
  }
}

/** What follows a transcript in a body that failed for good. */
async function giveUpTranscript(
  env: Pick<Env, "INGEST" | "SNAPSHOTS">,
  library: Library,
  itemId: string,
  src: string,
): Promise<void> {
  await clearPassing(env.SNAPSHOTS, library.userId, itemId, src);
  await enrichWhenHeard(env, library, itemId);
}

/**
 * The message for a job that is to run again. The job does not say whether the owner asked for a
 * visual pass; it exists because something queued it, so it keeps the owner's budget class. A
 * transcript in a body goes on as optional work, since the job does not say who asked and one
 * nobody asked for must not be made past 80% of the allowance. So one a member asked for, past
 * that, is forgotten like the others: its block offers the transcript again, which is the way to ask.
 */
export function messageOf(
  userId: string,
  itemId: string,
  stage: Stage,
  target: string,
): PipelineMessage {
  if (stage === "connect") return { stage, userId, itemId, highlightId: target };
  if (stage === "visual" && target) return { stage: "picture", userId, itemId, picture: target };
  if (stage === "visual") return { stage, userId, itemId, requested: true };
  if (stage === "transcribe" && target)
    return { stage: "media", userId, itemId, src: target, requested: false };
  return { stage, userId, itemId };
}

/** A stage's job has stalled when it has been queued or running this long without a change. */
export const STALLED_AFTER_MS = STAGE_LEASE_MS + 4 * 60 * 1000;

const STALLED_LIMIT = 50;

/**
 * Picks up pipeline stages that stalled: a consumer that died while it held one, or a message the
 * queue gave up on. Without this an item waits for its transcript or its summary for ever, as
 * nothing else looks at the job again. A stalled stage is queued again; once its runs and the
 * sweep's requeues together reach MAX_ATTEMPTS it is failed for good, like a stage whose message
 * ran out of retries. Runs from the cron
 * trigger; a second message for a stage that is in fact running finds it busy and waits.
 */
export async function recoverStalledJobs(
  env: Pick<Env, "DB" | "INGEST" | "SNAPSHOTS" | "WORKLOADS" | "MEMBER_STORE" | "ENVIRONMENT">,
  at = Date.now(),
): Promise<{ requeued: number; failed: number; reembeds: number }> {
  const stages = await stalledStages(env, at);
  // A re-embedding run is not a job row: its stalls are found by its own time (#261).
  const reembeds = await recoverStalledReembeds(env, STALLED_AFTER_MS, at);
  return { ...stages, reembeds };
}

/**
 * The stages of the library `env.DB` holds that did not finish: every member's in the database,
 * and its one member's in a store, whose alarm asks this (decision 1009).
 */
export async function stalledStages(
  env: Pick<Env, "DB" | "INGEST" | "SNAPSHOTS" | "WORKLOADS">,
  at = Date.now(),
): Promise<{ requeued: number; failed: number }> {
  // A video's or an episode's enrichment waits for its transcript, however long that takes: it is
  // not stalled while the transcript is still queued or running (issue #260). A transcript of
  // something in a body holds it back only this long: the summary is written again with it.
  const { results } = await env.DB.prepare(
    // A stage whose item is in Deleted is not stalled either: no run of it does anything. Its job
    // stays as it is, so the first sweep after the item is restored finds it (decision 1513).
    `SELECT j.user_id, j.item_id, j.stage, j.target_id, j.attempts FROM jobs j
     CROSS JOIN items i ON i.id = j.item_id AND i.user_id = j.user_id AND i.deleted_at IS NULL
     WHERE j.status IN ('queued', 'running') AND j.updated_at < ? AND ${accountOpenIn(env.DB, "j.user_id")}
       AND NOT (j.stage = 'enrich' AND EXISTS (SELECT 1 FROM jobs t WHERE t.user_id = j.user_id
         AND t.item_id = j.item_id AND t.stage = 'transcribe' AND t.target_id = ''
         AND t.status IN ('queued', 'running')))
     ORDER BY j.updated_at LIMIT ?`,
  )
    .bind(at - STALLED_AFTER_MS, STALLED_LIMIT)
    .all<{ user_id: string; item_id: string; stage: Stage; target_id: string; attempts: number }>();
  let requeued = 0;
  let failed = 0;
  // A resting account's summaries and transcripts are waiting, not stalled (decision 840): they
  // are neither queued nor counted, and go to the back so they keep no other job out of a sweep.
  // So are its captures, which wait for their description from the whole allowance on (1899).
  const levels = new Map<string, BudgetLevel>();
  // While the admin has transcripts switched off (decision 844), a transcript that needs a model
  // waits too. It is queued again all the same, since the stage finds a platform's captions
  // without a model (and stops there when it finds none, before it reads the recording), but
  // the requeue is not counted: however long the switch is off, waiting never gives it up.
  const transcriptsOff = !(await integrationOn(env.DB, "transcripts"));
  for (const job of results) {
    const library = new Library(env.DB, job.user_id);
    const { user_id: userId, item_id: itemId, stage } = job;
    const highlight =
      stage === "connect" ? await new Highlights(env.DB, userId).get(job.target_id) : null;
    const describes = highlight?.capture?.descriptionStatus === "pending";
    // A moment of a YouTube video is described by the same service, and no other highlight is.
    const counted = !(
      transcriptsOff &&
      (stage === "transcribe" || (await waitsToBeWatched(library, highlight)))
    );
    if (stage === "enrich" || stage === "transcribe" || describes) {
      let level = levels.get(userId);
      if (level === undefined) {
        level = await fairUseLevel(env.DB, userId, at);
        levels.set(userId, level);
        const waiting: Stage[] = [
          ...(admits(level, "essential") ? [] : (["enrich", "transcribe"] as const)),
          ...(admits(level, "standard") ? [] : (["connect"] as const)),
        ];
        if (waiting.length) await library.keepWaiting(waiting, at, at - STALLED_AFTER_MS);
      }
      if (!admits(level, describes ? "standard" : "essential")) continue;
    }
    // Checked for an uncounted stage too. A run that finds the switch off gives its try back
    // (`releaseWaiting`), so the tries such a job holds are runs that died or failed for another
    // reason, and it is given up like any other.
    if (job.attempts >= MAX_ATTEMPTS) {
      // Its runs died: out of time, out of memory, or cut off.
      if (!(await library.recordFailure(itemId, stage, OUR_FAULT, job.target_id, true))) continue;
      stageFault(stage);
      await insteadOfPage(env, library, itemId, stage);
      // Without a transcript the item is still enriched from what its page said.
      if (stage === "transcribe" && job.target_id)
        await giveUpTranscript(env, library, itemId, job.target_id);
      else if (stage === "transcribe") await sendEnrich(env, userId, itemId);
      else if (stage === "visual" && job.target_id) await enrichWhenHeard(env, library, itemId);
      else if (stage === "connect") await giveUpDescription(env.DB, userId, job.target_id);
      failed++;
      continue;
    }
    const message = messageOf(userId, itemId, stage, job.target_id);
    try {
      // Counted like a run, so a stage whose message never arrives is given up on as well.
      await library.releaseStalled(itemId, stage, job.target_id, at, counted);
      await env.INGEST.send(message);
      requeued++;
    } catch (error) {
      // One job that cannot be queued must not keep the others waiting; the next sweep retries.
      console.error("stalled job", stage, itemId, (error as Error).message);
    }
  }
  return { requeued, failed };
}
