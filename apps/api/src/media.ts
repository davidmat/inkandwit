/**
 * Video and audio (docs/architecture.md, "Media"; decisions 15 and 16). The transcribe stage gives
 * every video and audio item a transcript: the platform's captions where it publishes them, else
 * the `watch` workload for a YouTube video, else the `transcribe` workload over the audio file.
 * The transcript becomes timed paragraphs of the item's content, so the reader, highlights,
 * search and enrichment use it like any text. The visual pass notes what a video shows.
 */

import {
  BudgetRefused,
  type Cue,
  faultStatus,
  type Models,
  type Priority,
  parseVtt,
  VISUAL_GENERATOR,
  visualPass,
} from "@library/ai";
import type {
  Block,
  BlockTranscript,
  Item,
  ItemMedia,
  MediaPlayer,
  MediaStageStatus,
  VisualScene,
} from "@library/schema";
import { inlineText, youtubeVideoId } from "@library/schema";
import { FetchError, readCapped, readTextCapped } from "@library/schema/fetch";
import { effectiveConfig } from "./ai";
import { changeRow, changeRowRead } from "./changes";
import { WorkloadOff } from "./integrations/models";
import { itemEntry } from "./item-entry";
import type { Library, SnapshotRecord } from "./library";
import { canBeHeard, captionsInOrder, heardFile, pageMedia, vimeoPlayer } from "./page-media";
import { Missing, StageSkipped } from "./reasons";
import { fetchRecording, MAX_AUDIO_BYTES, mostHeard, splittable, TOO_LONG } from "./recording";
import { workedOnce } from "./shared-work";
import { addStored } from "./storage";
import { now } from "./util";
import { NeverHeard, watchWhole } from "./watched";
import { fileFailure } from "./what-came";

export { StageSkipped };

/** The heading put before a transcript in an item's content. */
export const TRANSCRIPT_HEADING = "Transcript";

/** Where an item's own copy of its media lives when the snapshot is a page that plays it. */
export function mediaKey(userId: string, itemId: string): string {
  return `media/${userId}/${itemId}/original`;
}

export function transcriptKey(userId: string, itemId: string): string {
  return `renditions/${userId}/${itemId}/transcript.json`;
}

function partialKey(userId: string, itemId: string): string {
  return `renditions/${userId}/${itemId}/transcript.partial.json`;
}

/** The stretches of a long video that were watched, while some are missing (`watched.ts`). */
function watchedKey(userId: string, itemId: string): string {
  return `renditions/${userId}/${itemId}/transcript.watched.json`;
}

/** A media file sent without its size is held in memory to store it, so it may be at most this. */
const MAX_UNSIZED_BYTES = 64 * 1024 * 1024;
/** A captions track is read up to this size. */
const MAX_CAPTIONS_BYTES = 5 * 1024 * 1024;

export function isMediaType(contentType: string): boolean {
  return /^(audio|video)\//i.test(contentType);
}

/** The public watch address of a YouTube item, which the video model takes as input. */
export function youtubeUrl(item: Pick<Item, "url">): string | null {
  try {
    const id = youtubeVideoId(new URL(item.url));
    return id ? `https://www.youtube.com/watch?v=${id}` : null;
  } catch {
    return null;
  }
}

/**
 * Groups timed pieces into paragraphs: a new paragraph after a pause of two seconds or more, or
 * once a paragraph is long enough and a sentence ends.
 */
export function transcriptBlocks(cues: Cue[]): Block[] {
  const blocks: Block[] = [];
  let text = "";
  let start = 0;
  let end = 0;
  const flush = () => {
    if (text) blocks.push({ type: "paragraph", content: [{ text }], time: { start, end } });
    text = "";
  };
  for (const cue of cues) {
    const pause = text && cue.start - end >= 2;
    const long = text.length >= 450 || (text.length >= 200 && /[.!?…。？！]["')\]]?$/.test(text));
    if (pause || long) flush();
    if (!text) start = cue.start;
    text = text ? `${text} ${cue.text}` : cue.text;
    end = Math.max(end, cue.end);
  }
  flush();
  return blocks;
}

/** The content without an earlier transcript: what extraction produced from the page. */
export function withoutTranscript(blocks: Block[]): Block[] {
  const kept = blocks.filter((b) => !(b.type === "paragraph" && b.time));
  const last = kept.at(-1);
  if (
    last?.type === "heading" &&
    last.content.length === 1 &&
    "text" in (last.content[0] as object) &&
    (last.content[0] as { text: string }).text === TRANSCRIPT_HEADING
  )
    kept.pop();
  return kept;
}

export interface TranscriptResult {
  cues: Cue[];
  source: "captions" | "watch" | "transcribe" | "page";
  language: string | null;
  /** The media file the transcript is of, when there is one (played in the web app). */
  mediaKey: string | null;
  mediaUrl: string | null;
  /** Lines may be missing: the video model's JSON broke part way and the rest was kept (#215). */
  partial?: boolean;
}

export interface MediaDeps {
  /** Fetches a file from the internet: captions, audio or video. */
  fetchFile: (url: string) => Promise<Response>;
  /**
   * Whether the admin has transcripts switched off (decision 844). Asked once the platform has no
   * captions and before anything is fetched or read for a model, so a transcript that waits for
   * the switch costs a look and no more each time it is queued again.
   */
  transcriptsOff?: () => Promise<boolean>;
  /**
   * Stores a fetched recording only if the member's library has room for it (decision 870), and
   * throws `NoRoom` when it has none. Left out, the file is stored without asking.
   */
  keepFile?: (
    response: Response,
    store: () => Promise<{ size: number }>,
  ) => Promise<{ size: number }>;
}

/** Stores a fetched media file in R2 without holding it in memory. */
export async function storeMedia(
  bucket: R2Bucket,
  key: string,
  response: Response,
  limit = MAX_AUDIO_BYTES,
  /** The name the server gave the file, kept with it: an item's first title. */
  name: string | null = null,
  /** What the file is called where it is too large. */
  what = "recording",
): Promise<{ size: number; contentType: string }> {
  if (!response.ok || !response.body) throw fileFailure(response.url, response);
  const contentType = (response.headers.get("content-type") ?? "application/octet-stream")
    .split(";")[0]
    ?.trim() as string;
  const named = name ? { customMetadata: { name } } : {};
  const length = Number(response.headers.get("content-length") ?? Number.NaN);
  const tooLarge = () =>
    new StageSkipped(
      `This ${what} is larger than the Library keeps, which is ${Math.round(limit / 1024 / 1024)} MB.`,
    );
  if (Number.isFinite(length) && length > limit) {
    await response.body.cancel().catch(() => {});
    throw tooLarge();
  }
  if (Number.isFinite(length) && length > 0) {
    const stream = new FixedLengthStream(length);
    const put = bucket.put(key, stream.readable, { httpMetadata: { contentType }, ...named });
    // A body that broke off ends both: the body's own error says why.
    const ended = await Promise.allSettled([response.body.pipeTo(stream.writable), put]);
    for (const end of ended) if (end.status === "rejected") throw end.reason;
    return { size: length, contentType };
  }
  // No length given: read it, up to a size a Worker can hold (servers that stream without a length
  // send small files in practice).
  let bytes: Uint8Array;
  try {
    bytes = await readCapped(response, Math.min(limit, MAX_UNSIZED_BYTES));
  } catch (error) {
    if (error instanceof FetchError && error.failure === "size")
      throw limit <= MAX_UNSIZED_BYTES
        ? tooLarge()
        : new StageSkipped(
            `The site did not say how large this ${what} is, and it is larger than the Library takes unasked. Download it and add the file.`,
          );
    throw error;
  }
  await bucket.put(key, bytes, { httpMetadata: { contentType }, ...named });
  return { size: bytes.byteLength, contentType };
}

/**
 * Stores what `fetchRecording` answered, as much of it as can be heard. What says its size was
 * refused for it there, so a file that is too large here is one that did not say.
 */
export function storeRecording(
  bucket: R2Bucket,
  key: string,
  { response, limit }: { response: Response; limit: number },
): Promise<{ size: number; contentType: string }> {
  return storeMedia(bucket, key, response, limit).catch((error: unknown) => {
    throw error instanceof StageSkipped ? new StageSkipped(TOO_LONG) : error;
  });
}

/**
 * Transcribes stored audio with the speech workload, in pieces when it is long. Progress is kept
 * in R2 (under `partial`) after every piece, so a retried delivery carries on where the last one
 * stopped, unless the file is not the size it was.
 */
export async function transcribeStored(
  bucket: R2Bucket,
  models: Models,
  file: { key: string; partial: string; priority: Priority },
): Promise<{ cues: Cue[]; language: string | null }> {
  const { key } = file;
  const head = await bucket.head(key);
  if (!head) throw new Missing(`the media file ${key} is missing from R2`);
  const contentType = head.httpMetadata?.contentType ?? "";
  const piece = models.transcribeChunkBytes;
  const cut = splittable(contentType);
  if (head.size > mostHeard(contentType) || (!cut && head.size > models.transcribeWholeBytes))
    throw new StageSkipped(TOO_LONG);
  const step = cut ? piece : Math.max(piece, head.size);
  const kept = await (await bucket.get(file.partial))?.json<{
    size?: number;
    next: number;
    elapsed: number;
    cues: Cue[];
    language: string | null;
  }>();
  const partial =
    kept && (kept.size ?? head.size) === head.size
      ? kept
      : { size: head.size, next: 0, elapsed: 0, cues: [], language: null };
  let guessed: string | null = null;
  while (partial.next < head.size) {
    const object = await bucket.get(key, { range: { offset: partial.next, length: step } });
    if (!object) throw new Missing(`the media file ${key} is missing from R2`);
    const bytes = new Uint8Array(await object.arrayBuffer());
    // The file changed under the transcript (replaced or cut short): stop rather than loop.
    if (bytes.byteLength === 0) throw new Missing(`the media file ${key} ended before its size`);
    const result = await models.transcribe(bytes, file.priority, {
      ...(contentType ? { mediaType: contentType } : {}),
      ...(partial.language ? { language: partial.language } : {}),
    });
    const offset = partial.elapsed;
    partial.cues.push(
      ...result.cues.map((c) => ({ start: c.start + offset, end: c.end + offset, text: c.text })),
    );
    // The rest is heard in the language of the first piece with words enough to tell: music, or a
    // jingle in another language, says nothing of an hour of talk (decision 1893).
    if (words(result.cues.map((cue) => cue.text).join(" ")) >= WORDS_THAT_TELL)
      partial.language ??= result.language;
    guessed ??= result.language;
    // The piece's length: as the model measured it, else up to its last words.
    partial.elapsed += result.duration ?? result.cues.at(-1)?.end ?? 0;
    partial.next += bytes.byteLength;
    if (partial.next < head.size) await bucket.put(file.partial, JSON.stringify(partial));
  }
  await bucket.delete(file.partial);
  return { cues: partial.cues, language: partial.language ?? guessed };
}

/** Words of a piece that tell which language a recording is in. */
const WORDS_THAT_TELL = 20;

/** The first of these captions that can be read, with the language they say they are in. */
export async function readCaptions(
  tracks: readonly { src: string; language?: string | null }[],
  deps: Pick<MediaDeps, "fetchFile">,
): Promise<{ cues: Cue[]; language: string | null } | null> {
  for (const { src, language } of tracks) {
    try {
      const response = await deps.fetchFile(src);
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        continue;
      }
      const cues = parseVtt(await readTextCapped(response, MAX_CAPTIONS_BYTES));
      if (cues.length) return { cues, language: language || null };
    } catch {
      // Try the next track, then the models.
    }
  }
  return null;
}

/** Finds or makes the transcript of a video or audio item. */
export async function transcriptFor(
  bucket: R2Bucket,
  models: Models,
  item: Item,
  snapshot: SnapshotRecord,
  userId: string,
  deps: MediaDeps,
  /** Does a video's watching once for everybody, where the item may share it (decision 999). */
  once: <T>(
    input: string[],
    work: () => Promise<T>,
    whole: (result: T) => boolean,
  ) => Promise<T> = (_input, work) => work(),
): Promise<TranscriptResult> {
  const media = await pageMedia(bucket, userId, item, snapshot);
  if (media) {
    // Captions the platform publishes for the saved page.
    const tracks = captionsInOrder(media.captions, item.language);
    const read = await readCaptions(
      tracks.map(({ url, language }) => ({ src: url, language })),
      deps,
    );
    if (read) {
      const mediaUrl = youtubeUrl(item) ? null : (media.audio ?? media.video);
      return { ...read, source: "captions", mediaKey: null, mediaUrl };
    }
  }
  // Everything below sends the item's content to a model (decision 33).
  if (item.doNotProcess)
    throw new StageSkipped("the item is marked do not process and the platform has no captions");
  if (await deps.transcriptsOff?.()) throw new WorkloadOff("transcribe");
  const youtube = youtubeUrl(item);
  if (youtube) {
    const away = media?.youtube?.away;
    // A stream ends, and its page was saved before: after some hours that says nothing any more.
    if (away === "live" && now() - item.createdAt < LIVE_MS)
      throw new StageSkipped("the video is live: its transcript can be made once it has ended");
    if (away === "private" || away === "gone") throw new StageSkipped(NOT_WATCHED);
    const { cues, language, partial } = await watchWhole(
      bucket,
      watchedKey(userId, item.id),
      models,
      youtube,
      media?.youtube?.seconds ?? null,
      once,
    ).catch((error: unknown) => {
      // What the video model answers for a video nobody but its owner can watch, or that is gone.
      if (error instanceof Error && /permission denied/i.test(error.message))
        throw new StageSkipped(NOT_WATCHED);
      if (error instanceof NeverHeard) throw new StageSkipped(NOT_ANSWERED);
      // It answers the same however often it is asked (seen four times in a row on staging).
      if (faultStatus(error) === 422 && /moderation/i.test((error as Error).message))
        throw new StageSkipped(NOT_ANSWERED);
      throw error;
    });
    // Kept, though lines may be missing: the video model's JSON broke part way (decision 611).
    if (partial)
      console.warn(
        `watch transcript of item ${item.id} is partial: its JSON broke, ${cues.length} cues kept`,
      );
    return {
      cues,
      source: "watch",
      language,
      mediaKey: null,
      mediaUrl: null,
      ...(partial ? { partial } : {}),
    };
  }
  let key: string;
  let mediaUrl: string | null = null;
  if (isMediaType(snapshot.contentType)) key = snapshot.key;
  else {
    mediaUrl = heardFile(media);
    if (!mediaUrl) throw new StageSkipped("no captions, audio or video found to transcribe");
    key = mediaKey(userId, item.id);
    if (!(await bucket.head(key))) {
      const recording = await fetchRecording(mediaUrl, deps.fetchFile);
      const { response } = recording;
      const store = () => storeRecording(bucket, key, recording);
      // The recording is a file the library keeps, so it needs room (decision 870).
      await (deps.keepFile ? deps.keepFile(response, store) : store());
    }
  }
  const { cues, language } = await transcribeStored(bucket, models, {
    key,
    partial: partialKey(userId, item.id),
    priority: "essential",
  });
  return { cues, source: "transcribe", language, mediaKey: key, mediaUrl };
}

/** How long a page that says its video is on air is believed. */
const LIVE_MS = 6 * 60 * 60 * 1000;
const NOT_ANSWERED = "The model that watches videos gives no answer about this one";
const NOT_WATCHED =
  "YouTube does not show this video to the app: it is private, restricted or gone";

/**
 * Deletes an item's copy of its recording when no transcript was made from it: the player does not
 * use it, and asking again fetches the recording again (decision 1891).
 */
export async function forgetCopy(
  env: Pick<Env, "DB" | "SNAPSHOTS">,
  userId: string,
  itemId: string,
): Promise<void> {
  const key = mediaKey(userId, itemId);
  const copy = await env.SNAPSHOTS.head(key);
  if (!copy) return;
  const used = await env.DB.prepare(
    `SELECT 1 FROM renditions WHERE user_id = ? AND item_id = ? AND kind = 'transcript'
       AND deleted_at IS NULL AND json_extract(data, '$.mediaKey') IS NOT NULL`,
  )
    .bind(userId, itemId)
    .first();
  if (used) return;
  await env.SNAPSHOTS.delete(key);
  await addStored(env.DB, userId, -copy.size);
}

/** Statements that store a transcript rendition (the cues themselves are in R2). */
export function transcriptRendition(
  db: D1Database,
  userId: string,
  itemId: string,
  result: TranscriptResult,
  at: number,
): D1PreparedStatement[] {
  const id = `${itemId}:transcript`;
  const data = {
    source: result.source,
    language: result.language,
    cues: result.cues.length,
    duration: result.cues.at(-1)?.end ?? 0,
    mediaKey: result.mediaKey,
    mediaUrl: result.mediaUrl,
    // Lines may be missing: the reader says so and offers to make it again (#215). Always
    // written, so a rendition without it is one made before, read again once (`partialOf`).
    partial: result.partial === true,
  };
  const generator = `${result.source}@1`;
  return [
    db
      .prepare(
        `INSERT INTO renditions (id, user_id, item_id, kind, generator, status, data, r2_key, created_at, updated_at)
         VALUES (?, ?, ?, 'transcript', ?, 'ready', ?, ?, ?, ?)
         ON CONFLICT (item_id, kind) DO UPDATE SET generator = excluded.generator, status = 'ready',
           data = excluded.data, r2_key = excluded.r2_key, updated_at = excluded.updated_at, deleted_at = NULL`,
      )
      .bind(
        id,
        userId,
        itemId,
        generator,
        JSON.stringify(data),
        transcriptKey(userId, itemId),
        at,
        at,
      ),
    changeRow(db, userId, "rendition", id, {
      itemId,
      kind: "transcript",
      generator,
      status: "ready",
      data,
      updatedAt: at,
    }),
  ];
}

/** A page transcript is at least this long; a show's notes that mention a transcript are not one. */
const MIN_PAGE_TRANSCRIPT_WORDS = 800;

/** "This is an edited transcript of…", "Below is the full transcript…": the page says it is one. */
const SAYS_TRANSCRIPT =
  /\b(this is|below is|here is|what follows is|the following is)\b[^.]{0,40}\btranscript\b/i;

function words(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/**
 * Whether the page's own text is the transcript (decision 470). Either one of its first two
 * paragraphs says the page is a transcript ("This is an edited transcript of…"), or a
 * "Transcript" heading is followed by most of the page's words. Either way it runs to 800 words
 * or more. Show notes that link to a transcript, or a "Transcript" heading over a link, are not.
 */
export function pageTranscript(blocks: Block[]): boolean {
  const text = (block: Block) =>
    block.type === "paragraph" || block.type === "heading" ? inlineText(block.content) : "";
  // Paragraphs with timings are a transcript this stage made earlier, not the page's text.
  const page = blocks.filter((block) => !(block.type === "paragraph" && block.time));
  const total = words(page.map(text).join(" "));
  if (total < MIN_PAGE_TRANSCRIPT_WORDS) return false;
  const opening = page
    .filter((block) => block.type === "paragraph")
    .slice(0, 2)
    .map(text);
  if (opening.some((paragraph) => SAYS_TRANSCRIPT.test(paragraph))) return true;
  const heading = page.findIndex(
    (block) =>
      block.type === "heading" && /^(full |episode |edited )?transcript$/i.test(text(block).trim()),
  );
  if (heading < 0) return false;
  return (
    words(
      page
        .slice(heading + 1)
        .map(text)
        .join(" "),
    ) >=
    total * 0.8
  );
}

/**
 * The transcribe stage: finds the transcript, stores it, and puts it in the item's content as
 * timed paragraphs after the page's own content. Returns whether enrichment should run now. A
 * page whose text is the transcript keeps its content as it is (decision 470).
 */
export async function transcribeItem(
  env: Pick<Env, "DB" | "SNAPSHOTS" | "SHARED" | "WORKLOADS">,
  library: Library,
  models: Models,
  itemId: string,
  deps: MediaDeps,
): Promise<{ enrich: boolean }> {
  const item = await library.getItem(itemId);
  if (!item) return { enrich: false };
  const snapshot = await library.getSnapshot(itemId);
  const content = await library.getContent(itemId);
  if (!snapshot || !content) throw new Missing("no snapshot or content to transcribe");
  if (snapshot.contentType.startsWith("text/html") && pageTranscript(content.blocks)) {
    const found = await pageMedia(env.SNAPSHOTS, library.userId, item, snapshot);
    const result: TranscriptResult = {
      cues: [],
      source: "page",
      language: item.language,
      mediaKey: null,
      // What the page plays, so the item page can play it (an episode's audio, a video file).
      mediaUrl: youtubeUrl(item) ? null : (found?.audio ?? found?.video ?? null),
    };
    const at = now();
    await env.DB.batch([
      ...transcriptRendition(env.DB, library.userId, itemId, result, at),
      library.jobDone(itemId, "transcribe", at),
    ]);
    // Content is unchanged, so enrichment (which waits for the transcript) starts now, decided
    // from the row as it is after the stage, as recordContent decides it. Nothing here goes to a
    // model, so an item marked "do not process" still gets its page transcript (like captions).
    const after = await library.getItem(itemId);
    return {
      enrich: !!after && !after.doNotProcess && after.enrichment !== "done",
    };
  }
  const config = await effectiveConfig(env);
  const from = { origin: await library.origin(itemId), url: item.url };
  let result: TranscriptResult;
  try {
    result = await transcriptFor(
      env.SNAPSHOTS,
      models,
      item,
      snapshot,
      library.userId,
      deps,
      (input, work, whole) =>
        workedOnce(env, "transcript", from, [...input, config.watch.model], work, whole),
    );
    if (!result.cues.length) throw new StageSkipped("nothing is said in the media");
  } catch (error) {
    if (error instanceof StageSkipped) await forgetCopy(env, library.userId, itemId);
    throw error;
  }
  const userId = library.userId;
  await env.SNAPSHOTS.put(
    transcriptKey(userId, itemId),
    JSON.stringify({
      cues: result.cues,
      source: result.source,
      language: result.language,
      // The rendition carries it too, for the reader (#215).
      ...(result.partial ? { partial: true } : {}),
    }),
    { httpMetadata: { contentType: "application/json" } },
  );
  const blocks: Block[] = [
    ...withoutTranscript(content.blocks),
    { type: "heading", level: 2, content: [{ text: TRANSCRIPT_HEADING }] },
    ...transcriptBlocks(result.cues),
  ];
  const at = now();
  await env.DB.batch([
    ...transcriptRendition(env.DB, userId, itemId, result, at),
    library.jobDone(itemId, "transcribe", at),
  ]);
  return library.recordContent(itemId, {
    blocks,
    extractor: {
      name: `${content.extractor.name.replace(/\+transcript$/, "")}+transcript`,
      version: content.extractor.version,
    },
    quality: content.quality,
    trace: { transcript: result.source },
    title: item.title,
    author: item.author,
    language: item.language ?? result.language,
  });
}

/**
 * The visual pass over a YouTube video: what it shows, in timed scenes, stored as a rendition and
 * added to the item's search entry. `requested` is the owner asking; otherwise it runs because
 * the video is queued, as optional work that waits from 80% of the allowance (decisions 16, 125
 * and 840).
 */
export async function visualPassItem(
  db: D1Database,
  library: Library,
  models: Models,
  itemId: string,
  requested: boolean,
): Promise<void> {
  const item = await library.getItem(itemId);
  if (!item) return;
  const url = youtubeUrl(item);
  if (!url) throw new StageSkipped("the visual pass needs a YouTube video");
  if (item.doNotProcess) throw new StageSkipped("the item is marked do not process");
  let scenes: VisualScene[];
  let partial = false;
  try {
    const pass = await visualPass(models, url, requested ? "standard" : "optional");
    scenes = pass.scenes;
    partial = pass.partial === true;
    // Kept, though scenes may be missing: the video model's JSON broke part way (decision 611).
    if (pass.partial)
      console.warn(
        `visual pass of item ${itemId} is partial: its JSON broke, ${scenes.length} scenes kept`,
      );
  } catch (error) {
    if (error instanceof BudgetRefused) throw new StageSkipped("the visual pass waits for now");
    throw error;
  }
  const at = now();
  const id = `${itemId}:visual`;
  // The reader says when scenes may be missing and offers to run it again (#519).
  const data = { scenes, partial };
  await db.batch([
    db
      .prepare(
        `INSERT INTO renditions (id, user_id, item_id, kind, generator, status, data, created_at, updated_at)
         VALUES (?, ?, ?, 'visual', ?, 'ready', ?, ?, ?)
         ON CONFLICT (item_id, kind) DO UPDATE SET generator = excluded.generator, status = 'ready',
           data = excluded.data, updated_at = excluded.updated_at, deleted_at = NULL`,
      )
      .bind(id, library.userId, itemId, VISUAL_GENERATOR, JSON.stringify(data), at, at),
    changeRow(db, library.userId, "rendition", id, {
      itemId,
      kind: "visual",
      generator: VISUAL_GENERATOR,
      status: "ready",
      data,
      updatedAt: at,
    }),
    ...(await itemEntry(db, library.userId, itemId, { scenes })),
    library.jobDone(itemId, "visual", at),
  ]);
}

/** Whether the visual pass should run on its own for this item: a queued YouTube video. */
export function visualPassAutomatic(item: Item): boolean {
  return (
    item.type === "video" &&
    item.shelf === "reading" &&
    !item.doNotProcess &&
    youtubeUrl(item) !== null
  );
}

/** An address that names an audio file by its extension. */
const AUDIO_FILE = /\.(mp3|m4a|aac|oga|ogg|opus|wav|flac)(?:[?#]|$)/i;

function stageStatus(job: { status: string } | null, ready: boolean): MediaStageStatus {
  if (ready) return "done";
  if (!job) return "none";
  return job.status === "failed" ? "failed" : job.status === "done" ? "done" : "pending";
}

/**
 * Whether a transcript is partial. A rendition made before #215 has no flag, and a model's
 * transcript of then kept it only in its file in R2 (decision 611): that file is read once, and
 * the flag written onto the rendition, so it is never read again.
 */
async function partialOf(
  db: D1Database,
  userId: string,
  itemId: string,
  transcript: Record<string, unknown> | null,
  bucket?: R2Bucket,
): Promise<boolean> {
  if (!transcript) return false;
  if (typeof transcript.partial === "boolean") return transcript.partial;
  if (transcript.source !== "watch" || !bucket) return false;
  const file = await bucket.get(transcriptKey(userId, itemId));
  if (!file) return false;
  const partial = ((await file.json()) as { partial?: boolean }).partial === true;
  const at = now();
  await db.batch([
    db
      .prepare(
        `UPDATE renditions SET data = json_set(data, '$.partial', json(?)), updated_at = ?
         WHERE user_id = ? AND item_id = ? AND kind = 'transcript' AND json_extract(data, '$.partial') IS NULL`,
      )
      .bind(partial ? "true" : "false", at, userId, itemId),
    // Clients keep renditions too: the change row says what the row holds now.
    changeRowRead(db, userId, "rendition", `${itemId}:transcript`, {
      sql: `SELECT json_object('itemId', item_id, 'kind', kind, 'generator', generator, 'status', status,
                'data', json(data), 'updatedAt', updated_at) AS fields
              FROM renditions WHERE user_id = ? AND item_id = ? AND kind = 'transcript'`,
      bind: [userId, itemId],
    }),
  ]);
  return partial;
}

/**
 * What the item page needs to play an item and show its transcript and visual pass, and how the
 * transcripts of what plays in its body stand (`body`, from `blockTranscripts`).
 */
export async function itemMedia(
  db: D1Database,
  library: Library,
  item: Item,
  fileUrl: string,
  body: BlockTranscript[],
  bucket?: R2Bucket,
): Promise<ItemMedia> {
  const [renditions, jobs, snapshot] = await Promise.all([
    db
      .prepare(
        "SELECT kind, data FROM renditions WHERE user_id = ? AND item_id = ? AND kind IN ('transcript', 'visual') AND deleted_at IS NULL",
      )
      .bind(library.userId, item.id)
      .all<{ kind: string; data: string }>(),
    db
      .prepare(
        // The item's own: a transcript of something in its body names the block as its target.
        "SELECT stage, status, error FROM jobs WHERE user_id = ? AND item_id = ? AND stage IN ('transcribe', 'visual') AND target_id = ''",
      )
      .bind(library.userId, item.id)
      .all<{ stage: string; status: string; error: string | null }>(),
    library.getSnapshot(item.id),
  ]);
  const data = (kind: string) => {
    const row = renditions.results.find((r) => r.kind === kind);
    return row ? (JSON.parse(row.data) as Record<string, unknown>) : null;
  };
  const job = (stage: string) => jobs.results.find((j) => j.stage === stage) ?? null;
  const transcript = data("transcript");
  const visual = data("visual");
  // Read once its text is in: until then the page may be saved again.
  const plays = item.type === "video" || item.type === "audio";
  const media =
    plays && bucket && snapshot && item.status === "ready"
      ? await pageMedia(bucket, library.userId, item, snapshot)
      : null;
  let player: MediaPlayer | null = null;
  const videoId = youtubeUrl(item) ? youtubeVideoId(new URL(item.url)) : null;
  const kind = item.type === "audio" ? "audio" : "video";
  // Anything else opens as its text, and what it plays is in there (decision 1040).
  if (item.type !== "video" && item.type !== "audio") player = null;
  else if (videoId) player = { kind: "youtube", videoId };
  else if (item.type === "video" && vimeoPlayer(item.url)) player = vimeoPlayer(item.url);
  else if (snapshot && isMediaType(snapshot.contentType)) player = { kind, src: fileUrl };
  else if (transcript?.mediaKey) player = { kind, src: fileUrl };
  else if (typeof transcript?.mediaUrl === "string")
    // A video page may offer only its episode's audio (decision 470): it plays as audio.
    player = {
      kind: AUDIO_FILE.test(transcript.mediaUrl) ? "audio" : kind,
      src: transcript.mediaUrl,
    };
  else if (media) {
    // Before its transcript, an episode plays what its page names (decision 852): the player
    // should not wait for the words.
    const src = media.audio ?? media.video;
    if (src) player = { kind: media.audio ? "audio" : kind, src };
  }
  const transcribeJob = job("transcribe");
  const partial = await partialOf(db, library.userId, item.id, transcript, bucket);
  const visualJob = job("visual");
  // A pass made before #519 has no flag, and nothing else kept it: it reads as whole.
  const visualPartial = visual?.partial === true;
  return {
    itemId: item.id,
    player,
    transcript: {
      // A partial transcript being made again is pending, and one whose redo failed says why
      // beside it (#215).
      status:
        partial && (transcribeJob?.status === "queued" || transcribeJob?.status === "running")
          ? "pending"
          : stageStatus(transcribeJob, transcript !== null),
      source: (transcript?.source as ItemMedia["transcript"]["source"]) ?? null,
      partial,
      error:
        !transcript || (partial && transcribeJob?.status === "failed")
          ? (transcribeJob?.error ?? null)
          : null,
      // Before its text is in nobody knows yet, and nothing is offered.
      ...(plays && snapshot && item.status === "ready"
        ? { possible: transcript !== null || canBeHeard(item, snapshot, media) }
        : {}),
    },
    visual: {
      // As a partial transcript: pending while it runs again, and why when that failed (#519).
      status:
        visualPartial && (visualJob?.status === "queued" || visualJob?.status === "running")
          ? "pending"
          : stageStatus(visualJob, visual !== null),
      scenes: (visual?.scenes as VisualScene[] | undefined) ?? [],
      partial: visualPartial,
      error:
        !visual || (visualPartial && visualJob?.status === "failed")
          ? (visualJob?.error ?? null)
          : null,
    },
    body,
  };
}

/** The key of an item's stored file: an uploaded or fetched file, or its media copy. */
export async function fileKey(
  bucket: R2Bucket,
  library: Library,
  itemId: string,
): Promise<string | null> {
  const snapshot = await library.getSnapshot(itemId);
  if (snapshot && !snapshot.contentType.startsWith("text/")) return snapshot.key;
  const key = mediaKey(library.userId, itemId);
  return (await bucket.head(key)) ? key : null;
}
