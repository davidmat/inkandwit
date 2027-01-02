import {
  captureOrigin,
  type ItemType,
  itemTypeForUrl,
  MAX_PDF_BYTES,
  MAX_UPLOAD_BYTES,
  savedAddress,
  serverPost,
  youtubeVideoId,
} from "@library/schema";
import { fileItemType, fileSnapshotKey, hashObject } from "../documents";
import { fetchFile } from "../file-fetch";
import { publishedPage } from "../from-feed";
import { podcastCapture } from "../integrations/podcasts";
import { postsCapture } from "../integrations/posts";
import { xPostCapture } from "../integrations/x-capture";
import { LibrarianActions } from "../librarian";
import type { Library } from "../library";
import { storeMedia } from "../media";
import { movedTo, type Page, type Unrendered } from "../page-fetch";
import type { PipelineMessage } from "../pipeline";
import { Missing, Refused, StageSkipped } from "../reasons";
import { fetchedOnce } from "../shared-work";
import { keepWithRoom } from "../storage";
import { now, sha256Hex } from "../util";
import {
  browserMessage,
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
  } else if (claim === "claimed") {
    // A link to a page the library has: there is nothing more to read.
    if ((await snapshotPage(env, library, item, deps, last)) === "merged") return;
  } else if ((await library.jobStatus(item.id, "extract")) !== "queued") {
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
  /** The address of the file, when a page at the item's own sends the reader on to it. */
  address = item.url,
): Promise<boolean> {
  const key = fileSnapshotKey(library.userId, item.id);
  let captureMethod: "client" | "server" = "client";
  // An upload was recorded with its item (decision 1885), and its bytes are the same still.
  let recorded: string | undefined;
  if (item.url.startsWith("upload:")) {
    const was = await library.getSnapshot(item.id);
    if (was?.key === key) recorded = was.contentHash;
    if (!(await env.SNAPSHOTS.head(key))) throw new Missing("the uploaded file is missing from R2");
  } else {
    const fromUrl = expected ?? itemTypeForUrl(item.url);
    if (expected ? !FILE_TYPES.has(fromUrl) : !isFileAddress(item.url)) return false;
    if (!(await env.SNAPSHOTS.head(key))) {
      const answer = await (deps.fetchFile ?? fetchFile)(address);
      // A page the client sent stands in for a file our server is not given.
      const sent = () => env.SNAPSHOTS.head(incomingKey(library.userId, item.id));
      if (!answer.ok) {
        await answer.body?.cancel().catch(() => {});
        if (await sent()) return false;
        throw fileFailure(item.url, answer);
      }
      const { head, response: whole } = await withHead(answer);
      const came = whatCame(whole, head, address);
      if (came.kind !== "file") {
        await whole.body?.cancel().catch(() => {});
        if (came.kind === "other" && !(await sent())) throw new StageSkipped(came.says);
        // A server that answers with a page (a sign-in wall, a viewer) is saved as a page.
        return false;
      }
      const response = new Response(whole.body, whole);
      response.headers.set("content-type", came.mediaType);
      // A PDF or EPUB is read whole into memory to extract it, so it gets the upload limit.
      const limit = { pdf: MAX_PDF_BYTES, epub: MAX_UPLOAD_BYTES }[came.type as string];
      const what = { pdf: "PDF", epub: "book" }[came.type as string];
      // A file behind a link is a file the library keeps, so it needs room (decision 870). With
      // none the stage fails at once, with the line that says so: the link stays saved, and the
      // reader's Retry fetches the file once there is room.
      await keepWithRoom(env.DB, library.userId, response, () =>
        storeMedia(env.SNAPSHOTS, key, response, limit, fileName(answer), what),
      );
    }
    captureMethod = "server";
  }
  const head = await env.SNAPSHOTS.head(key);
  if (!head) throw new Missing("the file was not stored");
  let contentType = head.httpMetadata?.contentType ?? "application/octet-stream";
  if (!fileItemType(contentType)) contentType = FILE_MEDIA_TYPES[item.type] ?? contentType;
  await library.recordSnapshot(item.id, {
    key,
    captureMethod,
    origin: captureOrigin({ url: item.url, by: captureMethod }),
    contentHash: recorded ?? (await hashObject(env.SNAPSHOTS, key)),
    contentType,
    size: head.size,
    recorded: recorded !== undefined,
  });
  return true;
}

/** Whether an address is a file's, as far as its ending says. A video on YouTube is a page. */
function isFileAddress(address: string): boolean {
  return FILE_TYPES.has(itemTypeForUrl(address)) && !youtubeVideoId(new URL(address));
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
 * What a new link that led to a page the library already has becomes: part of that page's item, as
 * if the page's own address had been saved (decision 1871). Activity says so, and can undo it. False
 * when the page is no item yet, or the two could not be merged.
 */
async function mergedInto(
  env: Env,
  library: Library,
  item: { id: string; url: string },
  address: string,
): Promise<boolean> {
  // An item that was read before has words and highlights of its own: it stays.
  if (await library.getSnapshot(item.id)) return false;
  const known = await library.savedPage(address, false, item.id);
  if (!known || known.item.status === "failed") return false;
  // Said on the item before it goes, so that an undo brings back one that can be tried again.
  await library.endCapture(item.id, "This link leads to a page that is in your library already.");
  let done = false;
  try {
    const merged = await new LibrarianActions(env.DB, library.userId).mergeItems(
      item.id,
      known.item.id,
      `The link ${item.url} leads to this page, which was saved before`,
    );
    done = !("error" in merged);
  } finally {
    // Not merged, or the merge broke off: the stage has its job again, to go on or to be tried again.
    if (!done) await library.goOnWithCapture(item.id);
  }
  return done;
}

/**
 * Stores an item's page as its snapshot: the one the client sent, or the one our server reads. An
 * address that answers with a file or a text is stored as that. What is read is kept with the
 * address it was read at, and the item moves to it (decision 1871).
 */
async function snapshotPage(
  env: Env,
  library: Library,
  item: { id: string; url: string; type: string },
  deps: StageDeps,
  last: boolean,
): Promise<"kept" | "merged"> {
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
  const at = (html: string, address = item.url): Page => ({ html, address });
  const xPage = async (address: string) => {
    const held = last && (await library.getSnapshot(item.id)) !== null;
    const html = await xPostCapture(env, deps.xApi ?? null, address, library.userId, held);
    return html === null ? null : at(html, address);
  };
  const read = async (address: string, unrendered?: Unrendered) => {
    const page = await deps.fetchPage(address, unrendered);
    return typeof page === "string" ? at(page, address) : page;
  };
  let page: Page;
  try {
    page =
      (written === null ? null : at(written)) ??
      (incoming
        ? at(await incoming.text(), incoming.customMetadata?.address)
        : ((await xPage(item.url)) ??
          // A public page is read once a day for everybody (decision 999).
          (await fetchedOnce(env, item.url, read, async (why) => {
            // Tried again once the switch is on.
            if (why === "off") await library.markUnrendered(item.id, now());
            // A browser that failed for a moment may show the page in another (#1079).
            if (why === "failed" && !last) throw new TryLater(browserMessage(item.url));
          }))));
  } catch (error) {
    if (error instanceof Refused) {
      // What the site keeps from our server may stand whole in the feed it offers (decision 1970).
      const published = await publishedPage(item.url, deps.fetchSource);
      if (published === null) throw error;
      page = at(published);
    } else if (error instanceof NotAPage) {
      // The address is not a page after all (decision 1612).
      const { came } = error;
      if (came.kind === "file") {
        if (await snapshotFile(env, library, item, deps, came.type, came.address)) return "kept";
        throw new TryLater(`${item.url} answered with a file once, and then with a page`);
      }
      if (came.kind === "post") {
        const post = savedAddress(came.address);
        page = (await xPage(post)) ?? (await read(post));
      } else {
        page = at(came.text, came.address);
        name = came.name;
        media = came.markdown ? "text/markdown" : "text/plain";
      }
    } else throw error;
  }
  const { address } = page;
  const moved = movedTo(item.url, address);
  if (moved && (await mergedInto(env, library, item, moved))) return "merged";
  const bytes = new TextEncoder().encode(page.html);
  const hash = await sha256Hex(bytes);
  const key = snapshotKey(library.userId, item.id, hash);
  await env.SNAPSHOTS.put(key, bytes, {
    httpMetadata: { contentType: `${media}; charset=utf-8` },
    // `url` is the address that was asked, `address` the one that answered.
    customMetadata: {
      url: item.url,
      ...(address === item.url ? {} : { address }),
      captureMethod,
      ...(name ? { name } : {}),
    },
  });
  // The server of such a post may be any host, so what it answers is trusted no more than its page.
  const directory = written !== null && !serverPost(new URL(item.url));
  await library.recordSnapshot(item.id, {
    key,
    captureMethod,
    // Both addresses have to be ones a stranger would be given the same page at.
    origin:
      captureOrigin({ url: address, by: captureMethod, directory }) === "private"
        ? "private"
        : captureOrigin({ url: item.url, by: captureMethod, directory }),
    contentHash: hash,
    contentType: media,
    size: bytes.byteLength,
    // A page or a text, whatever its address ends in: the reader decides by the type.
    ...(answersAsFile(item) ? { type: "article" as const } : {}),
    // A short link is judged by where it led: to a video, a post, a repository.
    ...(item.type === "article" && moved && !isFileAddress(moved)
      ? { type: itemTypeForUrl(moved) }
      : {}),
    movedTo: moved,
  });
  if (incoming) await env.SNAPSHOTS.delete(incomingKey(library.userId, item.id));
  return "kept";
}
