import {
  captureOrigin,
  type ItemType,
  itemTypeForUrl,
  MAX_UPLOAD_BYTES,
  serverPost,
  youtubeVideoId,
} from "@library/schema";
import { fileItemType, fileSnapshotKey, hashObject } from "../documents";
import { fetchFile } from "../file-fetch";
import { podcastCapture } from "../integrations/podcasts";
import { postsCapture } from "../integrations/posts";
import { xPostCapture } from "../integrations/x-capture";
import type { Library } from "../library";
import { StageSkipped, storeMedia } from "../media";
import type { PipelineMessage } from "../pipeline";
import { fetchedOnce } from "../shared-work";
import { keepWithRoom } from "../storage";
import { now, sha256Hex } from "../util";
import {
  FILE_MEDIA_TYPES,
  FILE_TYPES,
  fileFailure,
  fileName,
  NotAPage,
  TryLater,
  whatCame,
  withHead,
} from "../what-came";
import type { Claim, Item, StageDeps } from "./types";

/** Where a client-supplied page waits between the save request and the snapshot stage. */
export function incomingKey(userId: string, itemId: string): string {
  return `incoming/${userId}/${itemId}.html`;
}

export function snapshotKey(userId: string, itemId: string, hash: string): string {
  return `snapshots/${userId}/${itemId}/${hash}.html`;
}

/** Stores what the client sent or the address answers with, and queues its extraction. */
export async function snapshotStage(
  env: Env,
  library: Library,
  item: Item,
  claim: Claim,
  deps: StageDeps,
  last: boolean,
): Promise<void> {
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
  // A post whose page is an app's shell is asked of its service likewise
  // (decision 1639). One the service does not show anybody is what the client sent of it.
  const written =
    (await podcastCapture(env.DB, item.url, deps.fetchDirectory)) ??
    (await postsCapture(env.DB, item.url, {
      fetch: deps.fetchPosts,
      last,
      sent: incoming !== null,
    }));
  // The schedule leaves a page here too, one it read itself (`unrendered.ts`).
  const captureMethod =
    incoming && !written && incoming.customMetadata?.captureMethod !== "server"
      ? "client"
      : "server";
  // A link to an X post is read through the X API, once for every member (decision 667).
  let media = "text/html";
  let name: string | null = null;
  let page: string;
  try {
    page =
      written ??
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
    origin: captureOrigin({
      url: item.url,
      by: captureMethod,
      // The server of such a post may be any host, so what it answers is trusted no more than its page.
      directory: written !== null && !serverPost(new URL(item.url)),
    }),
    contentHash: hash,
    contentType: media,
    size: bytes.byteLength,
    // A page or a text, whatever its address ends in: the reader decides by the type.
    ...(answersAsFile(item) ? { type: "article" as const } : {}),
  });
  if (incoming) await env.SNAPSHOTS.delete(incomingKey(library.userId, item.id));
}
