/**
 * Ingestion pipeline stages (docs/architecture.md, "Capture and ingestion flow"). Each stage is a
 * queue message, is idempotent, and is retried by the queue. When a stage has failed on its last
 * attempt the item is marked failed and keeps whatever earlier stages produced.
 */

import {
  BudgetRefused,
  type Models,
  REPAIR_MAX_TOKENS,
  REPAIR_PROMPT,
  type Runner,
} from "@library/ai";
import { findMedia } from "@library/extractor/documents";
import {
  blockedText,
  botWall,
  EXTRACTOR_VERSION,
  extract,
  isShortPage,
  markdownToBlocks,
  type Repair,
} from "@library/extractor/server";
import { contentText } from "@library/reader/text";
import {
  captureOrigin,
  type ItemType,
  inlineText,
  itemTypeForUrl,
  MAX_UPLOAD_BYTES,
  youtubeVideoId,
} from "@library/schema";
import {
  decodePage,
  FetchError,
  isPublicHost,
  publicFetch,
  readCapped,
} from "@library/schema/fetch";
import { keepDeadLetters } from "./again";
import { agentRuntime } from "./agent/runtime";
import { effectiveConfig, gatewayRunner, modelsFor, modelsWith } from "./ai";
import { describePicture, queueDescriptions } from "./body-pictures";
import { clearPassing, queueAutomaticTranscripts, transcribeBlock } from "./body-transcripts";
import { saveThreadArticles } from "./captures";
import { connectHighlight, indexNote } from "./connect";
import { extractFile, fileItemType, fileSnapshotKey, hashObject, titleFromName } from "./documents";
import { pendingStatements } from "./encyclopedia/pending";
import { writeSourcePage } from "./encyclopedia/sources";
import { enrichItem } from "./enrichment";
import { fairUseLevel } from "./fair-use";
import { Highlights } from "./highlights";
import { IntegrationOff, integrationOn } from "./integrations/gateway";
import { podcastCapture } from "./integrations/podcasts";
import { renderPage } from "./integrations/rendering";
import { type XApi, XPostUnavailable, xApiFor, xCapture } from "./integrations/x-api";
import { xReader } from "./integrations/x-booking";
import { Ledger } from "./ledger";
import { Library, STAGE_LEASE_MS, type Stage } from "./library";
import {
  StageSkipped,
  storeMedia,
  transcribeItem,
  visualPassAutomatic,
  visualPassItem,
} from "./media";
import { describeCapture } from "./media-captures";
import { accountKept, accountOpen, accountOpenIn } from "./members";
import { type CheckMessage, Periodicals, sourceIo, textBlocks } from "./periodicals";
import { isMistake, stageFault } from "./reasons";
import { dropReembed, type ReembedMessage, recoverStalledReembeds, reembedBatch } from "./reembed";
import { freshReferences } from "./references";
import { dropFetched, fetchedOnce, onceFor, workedOnce } from "./shared-work";
import { keepWithRoom, NoRoom } from "./storage";
import { registerOf } from "./store/database";
import { type MoveMessage, moveStep } from "./store/moves";
import { isClosed } from "./store/moving";
import { memberEnv } from "./store/remote";
import { now, sha256Hex } from "./util";
import {
  type Came,
  FILE_MEDIA_TYPES,
  FILE_TYPES,
  fileFailure,
  fileName,
  goneMessage,
  isGone,
  NotAPage,
  passes,
  refusedMessage,
  retryAfter,
  SAVE_IT_YOURSELF,
  TryLater,
  whatCame,
  withHead,
} from "./what-came";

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

/** Where a client-supplied page waits between the save request and the snapshot stage. */
export function incomingKey(userId: string, itemId: string): string {
  return `incoming/${userId}/${itemId}.html`;
}

export function snapshotKey(userId: string, itemId: string, hash: string): string {
  return `snapshots/${userId}/${itemId}/${hash}.html`;
}

/** Visible text shorter than this means a plain fetch probably got a script shell or a block page. */
export const MIN_FETCHED_TEXT = 500;

/**
 * Told when a page needed a browser and was read without one, so what was got may be less than the
 * page: page rendering is switched off (`off`), the browser failed for a reason that passes
 * (`failed`), or the site gave the browser less than the plain fetch (`refused`).
 */
export type Unrendered = (why: "off" | "failed" | "refused") => Promise<void>;

export interface StageDeps {
  /** Fetches a page from the internet (only when the client sent no content). */
  fetchPage: (url: string, unrendered?: Unrendered) => Promise<string>;
  /** Fetches a file: a PDF, EPUB, audio or video address, captions, or a page's media. */
  fetchFile?: (url: string) => Promise<Response>;
  repair?: Repair;
  /** Reaches feed sources; tests serve saved fixtures instead. */
  fetchSource?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Sends model requests for a user; tests replace the gateway with recorded replies. */
  runner?: (userId: string) => Runner;
  /** Reads X posts through the official API (decision 666); null or missing reads X as a page. */
  xApi?: XApi | null;
  /** Asks Apple's podcast directory (decision 852); tests answer it with saved replies. */
  fetchDirectory?: (input: string, init?: RequestInit) => Promise<Response>;
}

export function defaultDeps(env: Env): StageDeps {
  return {
    fetchPage: (url, unrendered) => fetchPage(env, url, fetch, unrendered),
    fetchFile,
    xApi: xApiFor(env),
    runner: (userId) => gatewayRunner(env, userId),
  };
}

/** A saved page is fetched within this long, body included. */
const PAGE_TIMEOUT_MS = 20_000;
/** A saved page's HTML is read up to this size. */
const MAX_PAGE_BYTES = 10 * 1024 * 1024;
/**
 * A file (captions, a PDF, audio, video) is given up on when nothing of it arrives for this long:
 * a 240 MB episode from a slow server may take far longer in all, and is not cut off.
 */
const FILE_IDLE_MS = 60_000;

/**
 * Fetches a file from the internet on a public host, following redirects and checking each hop
 * (decision 709). An address that is not on a public host is skipped, not retried.
 */
export async function fetchFile(url: string): Promise<Response> {
  try {
    const { response } = await publicFetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; LibraryBot/1.0)" },
      timeoutMs: FILE_IDLE_MS,
      deadline: "idle",
    });
    return response;
  } catch (error) {
    if (error instanceof FetchError && (error.failure === "host" || error.failure === "address"))
      throw new StageSkipped(`${url} is not a file on a public host`);
    throw error;
  }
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
    if (claim === "claimed")
      // The mark for the next compile run is written with the enrichment, in one batch.
      await enrichItem(
        env.DB,
        env.VECTORS,
        library,
        models,
        item.id,
        () => pendingStatements(env.DB, library.userId, "item", item.id, "saved", now()),
        await onceFor(env, library, item.id),
      );
    else if ((await library.jobStatus(item.id, "enrich")) !== "done") return;
    // What follows a finished enrichment is safe to run twice, so a delivery that finds it done
    // runs it again, in case the one that enriched stopped before it (issue #260): the item's
    // source page, written without a model, and a queued video's visual pass (decision 16).
    await writeSourcePage(env.DB, library.userId, item.id);
    const enriched = await library.getItem(item.id);
    if (enriched && visualPassAutomatic(enriched))
      await queueVisualPass(env, library, item.id, false);
    return;
  }
  if (message.stage === "transcribe") {
    if (claim !== "claimed") return;
    const { enrich } = await transcribeItem(env, library, models, item.id, {
      fetchFile: deps.fetchFile ?? fetchFile,
      transcriptsOff: async () => !(await integrationOn(env.DB, "transcripts")),
      keepFile: (response, store) => keepWithRoom(env.DB, library.userId, response, store),
    });
    if (enrich) await enrichWhenHeard(env, library, item.id);
    return;
  }
  if (message.stage === "media") {
    if (claim === "claimed")
      await transcribeBlock(env, library, models, item, message.src, message.requested, {
        fetchFile: deps.fetchFile ?? fetchFile,
        transcriptsOff: async () => !(await integrationOn(env.DB, "transcripts")),
      });
    // The last of the item's transcripts sends the enrichment that waited for them all.
    await enrichWhenHeard(env, library, item.id);
    return;
  }
  if (message.stage === "picture") {
    if (claim === "claimed")
      await describePicture(
        env,
        library,
        models,
        item,
        message.picture,
        deps.fetchFile ?? fetchFile,
      );
    await enrichWhenHeard(env, library, item.id);
    return;
  }
  if (message.stage === "visual") {
    if (claim === "claimed")
      await visualPassItem(env.DB, library, models, item.id, message.requested);
    return;
  }
  if (message.stage === "connect") {
    if (claim === "claimed") {
      // A capture is described first, so its description is embedded and linked with it.
      const highlight = await new Highlights(env.DB, library.userId).get(message.highlightId);
      if (highlight?.capture) await describeCapture(env, library, models, highlight);
      await connectHighlight(env.DB, env.VECTORS, library, models, item.id, message.highlightId);
      await notifyReferences(env, library.userId, message.highlightId);
    }
    return;
  }

  if (message.stage === "snapshot") {
    if (claim === "claimed" && (await snapshotFile(env, library, item, deps))) {
      // An uploaded or fetched file: stored as it is (snapshotFile recorded it).
    } else if (claim === "claimed") await snapshotPage(env, library, item, deps, last);
    else if ((await library.jobStatus(item.id, "extract")) !== "queued") {
      return; // a duplicate delivery after extraction was already queued and taken
    }
    // Sent again by a duplicate delivery in case the first one stopped before sending it.
    await env.INGEST.send({
      stage: "extract",
      userId: library.userId,
      itemId: item.id,
    } satisfies PipelineMessage);
    return;
  }

  if (claim === "done") {
    // Content already stored: do not extract (or pay for repair) again. The delivery that stored
    // it may have stopped before queueing the transcript or the enrichment (issue #260).
    await afterExtract(env, library, item.id);
    return;
  }
  const snapshot = await library.getSnapshot(item.id);
  if (!snapshot) throw new Error("no snapshot to extract from");
  const file = await extractFile(env, library, item.id, item.url, snapshot);
  if (file) {
    if (file.type === "audio" || file.type === "video") await sendTranscribe(env, library, item.id);
    else {
      await queueDescriptions(env, library, item.id);
      if (file.enrich) await enrichWhenHeard(env, library, item.id);
    }
    return;
  }
  const object = await env.SNAPSHOTS.get(snapshot.key);
  if (!object) throw new Error(`snapshot ${snapshot.key} is missing from R2`);
  if (/^text\/(plain|markdown)$/.test(snapshot.contentType)) {
    // The name its server gave it is decoded already; its address is not.
    const name = object.customMetadata?.name;
    const { enrich } = await library.recordContent(
      item.id,
      textContent(
        await object.text(),
        snapshot.contentType === "text/markdown",
        titleFromName(name ?? new URL(item.url).pathname, !name),
      ),
    );
    await queueBodyWork(env, library, item.id);
    if (enrich) await enrichWhenHeard(env, library, item.id);
    return;
  }
  // Repair is a model call: it goes through the metered workload unless a test injects one, and
  // never runs for an item marked "do not process" (decision 33).
  // A resting account's page is extracted without it: reading goes on, at no cost.
  const repair = item.doNotProcess || resting ? undefined : (deps.repair ?? meteredRepair(models));
  const html = await object.text();
  // A page our server was refused is nobody's page: the next to ask reads the address again.
  const refused = async (by: string) => {
    if (snapshot.captureMethod === "server") await dropFetched(env, item.url);
    return new StageSkipped(blockedMessage(item.url, by, snapshot.captureMethod));
  };
  // A bot wall the owner's browser was showing when it saved: nothing to extract (decision 466).
  const wall = botWall(html);
  if (wall) throw await refused(wall);
  // The same public page is extracted once for everybody (decision 999): by the same code, which
  // the commit names, and with the same repair model or none.
  const result = await workedOnce(
    env,
    "extract",
    { origin: await library.origin(item.id), url: item.url },
    [
      // The address as this member wrote it: the page's links are read against it.
      item.url,
      snapshot.contentHash,
      EXTRACTOR_VERSION,
      env.COMMIT,
      repair ? ((await effectiveConfig(env)).repair?.model ?? "repaired") : "",
    ],
    () => extract({ html, url: item.url, repair }),
    (done) => blockedText(contentText(done.blocks)) === null,
  );
  // A block page set inside the site's own menus: only what was extracted shows it (decision 1380).
  const blocked = blockedText(contentText(result.blocks));
  if (blocked) throw await refused(blocked);
  // A page whose metadata says it is an audio file (a podcast episode) or a video is one.
  const type = result.type ?? (item.type === "article" ? findMedia(html, item.url).kind : null);
  const { enrich } = await library.recordContent(item.id, {
    blocks: result.blocks,
    extractor: result.extractor,
    quality: result.quality,
    trace: result.trace,
    title: result.title,
    author: result.author,
    published: result.published,
    language: result.language,
    type,
  });
  // Video and audio are enriched once their transcript is in the content.
  const final = type ?? item.type;
  // A thread's linked articles become items of their own (decision 14).
  if (final === "tweet") await saveThreadArticles(env, library, item.id, result.blocks);
  if (final === "video" || final === "audio") await sendTranscribe(env, library, item.id);
  await queueBodyWork(env, library, item.id);
  if (enrich) await enrichWhenHeard(env, library, item.id);
}

/**
 * Queues what follows an extraction that is done, when nothing queued it yet: a video's or an
 * episode's transcript, or the enrichment its job row waits for. A second message for a stage
 * already running or done is answered by its claim.
 */
async function afterExtract(env: Env, library: Library, itemId: string): Promise<void> {
  if ((await library.jobStatus(itemId, "extract")) !== "done") return;
  const item = await library.getItem(itemId);
  if (!item) return;
  if (item.type === "video" || item.type === "audio") {
    if ((await library.jobStatus(itemId, "transcribe")) === null)
      await sendTranscribe(env, library, itemId);
    await queueBodyWork(env, library, itemId);
    return;
  }
  await queueBodyWork(env, library, itemId);
  await enrichWhenHeard(env, library, itemId);
}

/**
 * Queues what is made of an item's body without being asked for: the transcripts of what it plays
 * and the descriptions of its figures.
 */
export async function queueBodyWork(
  env: Pick<Env, "DB" | "INGEST">,
  library: Library,
  itemId: string,
): Promise<void> {
  await queueAutomaticTranscripts(env, library, itemId);
  await queueDescriptions(env, library, itemId);
}

/**
 * Sends an item's enrichment if it waits, once every transcript of the item and every description
 * of a figure is made or given up on, so one summary knows them all. One whose transcripts take longer than a stalled job may
 * (`recoverStalledJobs`) is enriched without them, and again when they are there.
 */
async function enrichWhenHeard(
  env: Pick<Env, "INGEST">,
  library: Library,
  itemId: string,
): Promise<void> {
  if ((await library.jobStatus(itemId, "enrich")) !== "queued") return;
  if (await library.wordsUnderWay(itemId)) return;
  await sendEnrich(env, library.userId, itemId);
}

async function sendEnrich(env: Pick<Env, "INGEST">, userId: string, itemId: string): Promise<void> {
  await env.INGEST.send({ stage: "enrich", userId, itemId } satisfies PipelineMessage);
}

/** Queues the transcript of a video or audio item (enrichment follows it). */
export async function sendTranscribe(env: Env, library: Library, itemId: string): Promise<void> {
  await library.jobRow(itemId, "transcribe", "queued", Date.now()).run();
  await env.INGEST.send({
    stage: "transcribe",
    userId: library.userId,
    itemId,
  } satisfies PipelineMessage);
}

/** Queues the visual pass of a video: on the owner's request, or because it is queued. */
export async function queueVisualPass(
  env: Env,
  library: Library,
  itemId: string,
  requested: boolean,
): Promise<void> {
  const status = await library.jobStatus(itemId, "visual");
  if (!requested && status !== null) return; // asked for or done once already
  if (status === "queued" || status === "running") return;
  await library.jobRow(itemId, "visual", "queued", Date.now()).run();
  await env.INGEST.send({
    stage: "visual",
    userId: library.userId,
    itemId,
    requested,
  } satisfies PipelineMessage);
}

/**
 * Stores an item's file as its snapshot when it is one: an upload (already in R2) or an address
 * that is a PDF, EPUB, audio or video file. Returns false for a web page, and for an address that
 * answered with one.
 */
async function snapshotFile(
  env: Env,
  library: Library,
  item: { id: string; url: string; type: string },
  deps: StageDeps,
  /** What the address is known to answer with; else what its ending says. */
  expected?: ItemType,
): Promise<boolean> {
  const key = fileSnapshotKey(library.userId, item.id);
  let captureMethod: "client" | "server" = "client";
  if (item.url.startsWith("upload:")) {
    if (!(await env.SNAPSHOTS.head(key))) throw new Error("the uploaded file is missing from R2");
  } else {
    const fromUrl = expected ?? itemTypeForUrl(item.url);
    if (!FILE_TYPES.has(fromUrl) || youtubeVideoId(new URL(item.url))) return false;
    if (!(await env.SNAPSHOTS.head(key))) {
      const answer = await (deps.fetchFile ?? fetchFile)(item.url);
      // A page the client sent stands in for a file our server is not given.
      const sent = () => env.SNAPSHOTS.head(incomingKey(library.userId, item.id));
      if (!answer.ok) {
        await answer.body?.cancel().catch(() => {});
        if (await sent()) return false;
        throw fileFailure(item.url, answer);
      }
      const { head, response: whole } = await withHead(answer);
      const came = whatCame(whole, head, item.url);
      if (came.kind !== "file") {
        await whole.body?.cancel().catch(() => {});
        if (came.kind === "other" && !(await sent())) throw new StageSkipped(came.says);
        // A server that answers with a page (a sign-in wall, a viewer) is saved as a page.
        return false;
      }
      const response = new Response(whole.body, whole);
      response.headers.set("content-type", came.mediaType);
      // A PDF or EPUB is read whole into memory to extract it, so it gets the upload limit.
      const document = came.type === "pdf" || came.type === "epub";
      // A file behind a link is a file the library keeps, so it needs room (decision 870). With
      // none the stage fails at once, with the line that says so: the link stays saved, and the
      // reader's Retry fetches the file once there is room.
      await keepWithRoom(env.DB, library.userId, response, () =>
        storeMedia(
          env.SNAPSHOTS,
          key,
          response,
          document ? MAX_UPLOAD_BYTES : undefined,
          fileName(answer),
        ),
      );
    }
    captureMethod = "server";
  }
  const head = await env.SNAPSHOTS.head(key);
  if (!head) throw new Error("the file was not stored");
  let contentType = head.httpMetadata?.contentType ?? "application/octet-stream";
  if (!fileItemType(contentType)) contentType = FILE_MEDIA_TYPES[item.type] ?? contentType;
  await library.recordSnapshot(item.id, {
    key,
    captureMethod,
    origin: captureOrigin({ url: item.url, by: captureMethod }),
    contentHash: await hashObject(env.SNAPSHOTS, key),
    contentType,
    size: head.size,
  });
  return true;
}

/** Whether an item has a file's type, by its address or by what was there before. */
function answersAsFile(item: { url: string; type: string }): boolean {
  if (item.type === "pdf" || item.type === "epub") return true;
  // A page that plays a video or a recording keeps its type; only an address's ending is no proof.
  if (!FILE_TYPES.has(item.type)) return false;
  const url = new URL(item.url);
  return !youtubeVideoId(url) && itemTypeForUrl(item.url) === item.type;
}

/**
 * Stores an item's page as its snapshot: the one the client sent, or the one our server reads. An
 * address that answers with a file or a text is stored as that.
 */
async function snapshotPage(
  env: Env,
  library: Library,
  item: { id: string; url: string; type: string },
  deps: StageDeps,
  last: boolean,
): Promise<void> {
  const incoming = await env.SNAPSHOTS.get(incomingKey(library.userId, item.id));
  // An episode on Apple Podcasts is looked up in Apple's directory, whatever the client sent:
  // its page plays nothing a save can find (decision 852).
  const episode = await podcastCapture(env.DB, item.url, deps.fetchDirectory);
  // The schedule leaves a page here too, one it read itself (`unrendered.ts`).
  const captureMethod =
    incoming && !episode && incoming.customMetadata?.captureMethod !== "server"
      ? "client"
      : "server";
  // A link to an X post is read through the X API, once for every member (decision 667).
  let media = "text/html";
  let name: string | null = null;
  let page: string;
  try {
    page =
      episode ??
      (incoming
        ? await incoming.text()
        : ((await xPostCapture(env, deps.xApi ?? null, item.url, library.userId)) ??
          // A public page is read once a day for everybody (decision 999).
          (await fetchedOnce(
            env,
            item.url,
            (address, unrendered) => deps.fetchPage(address, unrendered),
            async (why) => {
              // Tried again once the switch is on.
              if (why === "off") await library.markUnrendered(item.id, now());
              // A browser that failed for a moment may show the page in another (#1079).
              if (why === "failed" && !last)
                throw new TryLater("Browser Rendering did not answer, and the page needs one");
            },
          ))));
  } catch (error) {
    if (!(error instanceof NotAPage)) throw error;
    // The address is not a page after all (decision 1612).
    if (error.came.kind === "file") {
      if (await snapshotFile(env, library, item, deps, error.came.type)) return;
      throw new TryLater(`${item.url} answered with a file once, and then with a page`);
    }
    page = error.came.text;
    name = error.came.name;
    media = error.came.markdown ? "text/markdown" : "text/plain";
  }
  const bytes = new TextEncoder().encode(page);
  const hash = await sha256Hex(bytes);
  const key = snapshotKey(library.userId, item.id, hash);
  await env.SNAPSHOTS.put(key, bytes, {
    httpMetadata: { contentType: `${media}; charset=utf-8` },
    customMetadata: { url: item.url, captureMethod, ...(name ? { name } : {}) },
  });
  await library.recordSnapshot(item.id, {
    key,
    captureMethod,
    origin: captureOrigin({ url: item.url, by: captureMethod, directory: episode !== null }),
    contentHash: hash,
    contentType: media,
    size: bytes.byteLength,
    // A page or a text, whatever its address ends in: the reader decides by the type.
    ...(answersAsFile(item) ? { type: "article" as const } : {}),
  });
  if (incoming) await env.SNAPSHOTS.delete(incomingKey(library.userId, item.id));
}

/** How long a stage waits for a library that is being moved before it looks again. */
export const MOVING_WAIT_SECONDS = 60;

const triesOf = (body: PipelineMessage) => (body.again ? ATTEMPTS_AGAIN : MAX_ATTEMPTS);

/** The longest a stage waits because a site asked it to, in seconds: a stage waits less than its lease. */
const MAX_ASKED_WAIT = STAGE_LEASE_MS / 1000 - 60;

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
    } catch (error) {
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
      const reason = error instanceof Error ? error.message : String(error);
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
      if (final) {
        if (isMistake(error)) stageFault(stage);
        await library.recordFailure(body.itemId, stage, reason, target, !lasting);
        // Without a transcript the item is still enriched from what its page said.
        if (body.stage === "transcribe") await sendEnrich(env, body.userId, body.itemId);
        if (body.stage === "media") await giveUpTranscript(env, library, body.itemId, target);
        if (body.stage === "picture") await enrichWhenHeard(env, library, body.itemId);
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
    `SELECT user_id, item_id, stage, target_id, attempts FROM jobs j
     WHERE status IN ('queued', 'running') AND updated_at < ? AND ${accountOpenIn(env.DB, "j.user_id")}
       AND NOT (stage = 'enrich' AND EXISTS (SELECT 1 FROM jobs t WHERE t.user_id = j.user_id
         AND t.item_id = j.item_id AND t.stage = 'transcribe' AND t.target_id = ''
         AND t.status IN ('queued', 'running')))
     ORDER BY updated_at LIMIT ?`,
  )
    .bind(at - STALLED_AFTER_MS, STALLED_LIMIT)
    .all<{ user_id: string; item_id: string; stage: Stage; target_id: string; attempts: number }>();
  let requeued = 0;
  let failed = 0;
  // A resting account's summaries and transcripts are waiting, not stalled (decision 840): they
  // are neither queued nor counted, and go to the back so they keep no other job out of a sweep.
  const rests = new Map<string, boolean>();
  // While the admin has transcripts switched off (decision 844), a transcript that needs a model
  // waits too. It is queued again all the same, since the stage finds a platform's captions
  // without a model (and stops there when it finds none, before it reads the recording), but
  // the requeue is not counted: however long the switch is off, waiting never gives it up.
  const transcriptsOff = !(await integrationOn(env.DB, "transcripts"));
  for (const job of results) {
    const library = new Library(env.DB, job.user_id);
    const { user_id: userId, item_id: itemId, stage } = job;
    const counted = !(stage === "transcribe" && transcriptsOff);
    if (stage === "enrich" || stage === "transcribe") {
      let resting = rests.get(userId);
      if (resting === undefined) {
        resting = (await fairUseLevel(env.DB, userId, at)) === "resting";
        rests.set(userId, resting);
        if (resting) await library.keepWaiting(at, at - STALLED_AFTER_MS);
      }
      if (resting) continue;
    }
    // Checked for an uncounted stage too. A run that finds the switch off gives its try back
    // (`releaseWaiting`), so the tries such a job holds are runs that died or failed for another
    // reason, and it is given up like any other.
    if (job.attempts >= MAX_ATTEMPTS) {
      // Its runs died: out of time, out of memory, or cut off.
      stageFault(stage);
      await library.recordFailure(
        itemId,
        stage,
        `it did not finish in ${job.attempts} attempts`,
        job.target_id,
        true,
      );
      // Without a transcript the item is still enriched from what its page said.
      if (stage === "transcribe" && job.target_id)
        await giveUpTranscript(env, library, itemId, job.target_id);
      else if (stage === "transcribe") await sendEnrich(env, userId, itemId);
      else if (stage === "visual" && job.target_id) await enrichWhenHeard(env, library, itemId);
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

/** What an X post X does not show says, in the item's failure (#278). */
export const X_POST_UNAVAILABLE =
  "X does not show this post: it was deleted, its account is protected, or X withholds it. If you can see it on X, save it with the Chrome extension.";

/**
 * An X post's capture from the API, or null to read the address as a page. A post X answered it
 * does not have fails the save: its page is only X's error page (#278).
 */
async function xPostCapture(
  env: Env,
  api: XApi | null,
  url: string,
  userId: string,
): Promise<string | null> {
  try {
    return await xCapture(env.DB, api, url, { reader: xReader(env, userId) });
  } catch (error) {
    if (error instanceof XPostUnavailable) throw new StageSkipped(X_POST_UNAVAILABLE);
    throw error;
  }
}

/** What a blocked item says: who blocked it, and how the owner can still save it. */
export function blockedMessage(url: string, vendor: string, from: "client" | "server"): string {
  const site = new URL(url).hostname.replace(/^www\./, "");
  return from === "server"
    ? `${site} answered the Library's server with a bot check (${vendor}) instead of the page. ${SAVE_IT_YOURSELF}`
    : `The page was a bot check (${vendor}) when it was saved. Open it in the browser, pass the check, and save it again.`;
}

/**
 * Plain fetch first; Browser Rendering when the plain response is an error, nearly empty or a bot
 * wall. A wall from both is refused rather than saved as the item (decision 466). `unrendered` is
 * called with `off` when a browser was needed and page rendering is switched off, whether the page
 * is then kept as the plain fetch got it or fails, so it can be tried again once the switch is on
 * (decision 1031), and with `failed` when the plain fetch's short page is kept because a browser
 * did not get the page either (decision 1510).
 */
export async function fetchPage(
  env: Pick<Env, "BROWSER" | "DB">,
  url: string,
  fetchImpl = fetch,
  unrendered?: Unrendered,
): Promise<string> {
  // Browser Rendering runs outside this Worker's public-only fetch, so the host is checked first.
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new StageSkipped(`${url} is not a web address`);
  }
  if (!isPublicHost(host)) throw new StageSkipped(`${url} is not on a public host`);
  let html = "";
  // A bot wall's body is kept apart: it is never the page, but says who blocked it.
  let wall: string | null = null;
  /** What the site answered our plain fetch; 0 when it was not reached. */
  let plain = 0;
  let wait = 0;
  try {
    const answer = await publicFetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; LibraryBot/1.0)",
        Accept: "text/html,*/*",
      },
      timeoutMs: PAGE_TIMEOUT_MS,
      fetch: fetchImpl,
    });
    plain = answer.response.status;
    wait = retryAfter(answer.response);
    const { head, response } = await withHead(answer.response);
    const came: Came = response.ok ? whatCame(response, head, answer.url.href) : { kind: "page" };
    if (came.kind === "file" || came.kind === "other")
      await response.body?.cancel().catch(() => {});
    if (came.kind === "other") throw new StageSkipped(came.says);
    if (came.kind === "file") throw new NotAPage(came);
    const text = decodePage(
      await readCapped(response, MAX_PAGE_BYTES),
      response.headers.get("content-type") ?? "",
    );
    if (came.kind === "text") throw new NotAPage({ ...came, text, name: fileName(response) });
    wall = botWall(text);
    if (response.ok && !wall) html = text;
  } catch (error) {
    if (error instanceof StageSkipped || error instanceof NotAPage) throw error;
    // A redirect to a private address or a non-web address, a redirect chain too long, or a page
    // over the size limit, is refused outright: Browser Rendering would fetch it again, follow the
    // same chain unchecked and read it with no limit. Only a host that cannot be reached, or a
    // timeout, falls through to Browser Rendering.
    if (error instanceof FetchError && error.failure === "host")
      throw new StageSkipped(`${url} redirects to an address that is not on a public host`);
    if (error instanceof FetchError && error.failure === "address")
      throw new StageSkipped(`${url} redirects to an address that is not a web page`);
    if (error instanceof FetchError && error.failure === "redirects")
      throw new StageSkipped(`${url} redirects too many times`);
    if (error instanceof FetchError && error.failure === "size")
      throw new StageSkipped(`${url} is larger than ${MAX_PAGE_BYTES / 1024 / 1024} MB`);
  }
  if (visibleTextLength(html) >= MIN_FETCHED_TEXT) return html;
  let renderError: string;
  let off = false;
  try {
    // Through the integrations gateway (decision 844), which throws while the admin has page
    // rendering switched off.
    const rendered = await renderPage(env, url);
    const site = rendered.site ?? 200;
    if (rendered.html) {
      const renderedWall = botWall(rendered.html);
      // The site told the browser what it told our plain fetch: whatever the page that says it
      // looks like, it is none to keep (#1079).
      const gone = isGone(site) && !html;
      // A short page under any other failure's status is the site's refusal, in whatever words
      // (decision 1380). A long one is kept: some sites answer a real page with such a status.
      const refused = site >= 400 && isShortPage(rendered.html);
      if (!renderedWall && !gone && !refused) return rendered.html;
      // A status that passes is asked again. For the rest trying again will not help.
      if (renderedWall || !passes(site)) {
        if (!html)
          throw new StageSkipped(
            renderedWall
              ? blockedMessage(url, renderedWall, "server")
              : gone
                ? goneMessage(url)
                : refusedMessage(url),
          );
        await unrendered?.("refused");
        return html;
      }
    }
    renderError = rendered.html
      ? `the site answered ${site}`
      : `Browser Rendering returned ${rendered.status}`;
    // Rendering answered and could not load the page (not a rate limit or an outage): after a
    // wall from the plain fetch, trying again would only meet the wall again.
    const transient = rendered.html !== null || rendered.status === 429 || rendered.status >= 500;
    if (!html && wall && !transient) throw new StageSkipped(blockedMessage(url, wall, "server"));
    if (!html && isGone(plain) && !transient) throw new StageSkipped(goneMessage(url));
  } catch (error) {
    if (error instanceof StageSkipped) throw error;
    off = error instanceof IntegrationOff;
    if (off) await unrendered?.("off");
    // Switched off, no browser will open the page however often the stage runs: a wall from the
    // plain fetch is final at once, as it is when rendering answered that it could not load the
    // page. The item never waits for the switch instead (decision 844): a save from the
    // extension, the way past a wall, replaces a failed item and leaves a waiting one alone
    // (decision 752).
    if (off && !html && wall) throw new StageSkipped(blockedMessage(url, wall, "server"));
    if (off && isGone(plain)) throw new StageSkipped(goneMessage(url));
    renderError = (error as Error).message;
  }
  // Rendering failed, but the plain response had something: keep that.
  if (html) {
    if (!off) await unrendered?.("failed");
    return html;
  }
  // A plain-fetch wall while rendering was rate limited, down or unreachable: an ordinary error,
  // so the queue tries again, and the last attempt's message still says what blocked the page.
  if (wall)
    throw new TryLater(
      `${blockedMessage(url, wall, "server")} (Browser Rendering: ${renderError})`,
      wait,
    );
  throw new TryLater(`could not fetch ${url}: ${renderError}`, wait);
}

export function visibleTextLength(html: string): number {
  return html
    .replace(/<(script|style|noscript|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim().length;
}

/**
 * Model repair through the `repair` workload (decision 97): an essential call, since the item
 * would otherwise be unreadable, metered like every other model call.
 */
export function meteredRepair(models: Models): Repair {
  return async ({ html, url }) =>
    repairText(
      await models.chat(
        "repair",
        [
          { role: "system", content: REPAIR_PROMPT },
          { role: "user", content: `URL: ${url}\n\n${html}` },
        ],
        "essential",
        { maxTokens: REPAIR_MAX_TOKENS },
      ),
    );
}

/** Most characters of a text file that become an item's text. */
const MAX_TEXT = 1_000_000;

/** What a text or Markdown file holds, as an item's content. No model reads it. */
function textContent(text: string, markdown: boolean, name: string) {
  const kept = text.slice(0, MAX_TEXT).replace(/\r\n?/g, "\n");
  const blocks = markdown ? markdownToBlocks(kept) : textBlocks(kept);
  const [first] = blocks;
  const heading = markdown && first?.type === "heading" ? inlineText(first.content).trim() : "";
  return {
    blocks,
    extractor: { name: markdown ? "markdown" : "text", version: "1" },
    quality: blocks.length ? 1 : 0,
    trace: {
      file: markdown ? "text/markdown" : "text/plain",
      ...(text.length > MAX_TEXT ? { truncated: true } : {}),
    },
    title: heading || name,
    author: null,
    language: null,
  };
}

/** Reads the Markdown out of a repair reply, without a code fence around it. */
export function repairText(text: string): string {
  if (!text.trim()) throw new Error("repair returned no text");
  return text.replace(/^```(?:markdown|md)?\n([\s\S]*)\n```\s*$/, "$1");
}

/**
 * Tells the Librarian about references cited in a new highlight, so it can follow them (decision
 * 43). Only highlights that cite something new wake it; a failure never fails the stage.
 */
async function notifyReferences(env: Env, userId: string, highlightId: string): Promise<void> {
  try {
    if (!(await freshReferences(env.DB, userId, highlightId)).length) return;
    await agentRuntime(env).run(
      userId,
      { kind: "references", highlightId },
      `references:${highlightId}`,
    );
  } catch (error) {
    console.error("could not hand the highlight's references to the Librarian", error);
  }
}
