/** The extract stage: an item's text is read out of its snapshot. */
import { type Models, REPAIR_MAX_TOKENS, REPAIR_PROMPT } from "@library/ai";
import {
  blockedText,
  botWall,
  EXTRACTOR_VERSION,
  extract,
  markdownToBlocks,
  type Repair,
} from "@library/extractor/server";
import { contentText } from "@library/reader/text";
import { type Block, inlineText } from "@library/schema";
import { effectiveConfig } from "../ai";
import { queueDescriptions } from "../body-pictures";
import { saveThreadArticles } from "../captures";
import { extractFile, titleFromName } from "../documents";
import type { Library } from "../library";
import { blockedMessage } from "../page-fetch";
import { canBeHeard, pageMedia } from "../page-media";
import { keepPictures, takePictures } from "../page-pictures";
import { textBlocks } from "../periodicals";
import { Missing, StageSkipped } from "../reasons";
import { dropFetched, workedOnce } from "../shared-work";
import { isBinary } from "../what-came";
import { enrichWhenHeard, queueBodyWork, sendTranscribe } from "./send";
import type { Claim, Item, StageDeps } from "./types";

/**
 * Reads the item's text out of its snapshot and queues what follows. A `resting` account's page is
 * read without the repair model.
 */
export async function extractStage(
  env: Env,
  library: Library,
  models: Models,
  item: Item,
  claim: Claim,
  deps: StageDeps,
  resting: boolean,
): Promise<void> {
  if (claim === "done") {
    // Content already stored: do not extract (or pay for repair) again. The delivery that stored
    // it may have stopped before queueing the transcript or the enrichment (issue #260).
    await afterExtract(env, library, item.id);
    return;
  }
  const snapshot = await library.getSnapshot(item.id);
  if (!snapshot) throw new Missing("no snapshot to extract from");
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
  if (!object) throw new Missing(`snapshot ${snapshot.key} is missing from R2`);
  if (/^text\/(plain|markdown)$/.test(snapshot.contentType)) {
    // The name its server gave it is decoded already; its address is not.
    const name = object.customMetadata?.name;
    const { enrich } = await library.recordContent(
      item.id,
      textContent(
        textOf(new Uint8Array(await object.arrayBuffer())),
        snapshot.contentType === "text/markdown",
        titleFromName(name ?? new URL(item.url).pathname, !name),
      ),
    );
    await queueBodyWork(env, library, item.id);
    if (enrich) await enrichWhenHeard(env, library, item.id);
    return;
  }
  // The address the page was read at, which its links and pictures are relative to, and the one
  // that was asked for it.
  const address = object.customMetadata?.address ?? item.url;
  const asked = object.customMetadata?.url ?? item.url;
  // Repair is a model call: it goes through the metered workload unless a test injects one, and
  // never runs for an item marked "do not process" (decision 33).
  // A resting account's page is extracted without it: reading goes on, at no cost.
  const repair = item.doNotProcess || resting ? undefined : (deps.repair ?? meteredRepair(models));
  const { html, taken } = takePictures(await object.text());
  // A page our server was refused is nobody's page: the next to ask reads the address again.
  const refused = async (by: string) => {
    if (snapshot.captureMethod === "server") await dropFetched(env, asked);
    return new StageSkipped(blockedMessage(address, by, snapshot.captureMethod));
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
      // The page's links are read against it.
      address,
      snapshot.contentHash,
      EXTRACTOR_VERSION,
      env.COMMIT,
      repair ? ((await effectiveConfig(env)).repair?.model ?? "repaired") : "",
    ],
    () => extract({ html, url: address, repair }),
    (done) => blockedText(contentText(done.blocks)) === null,
  );
  // A block page set inside the site's own menus: only what was extracted shows it (decision 1380).
  const blocked = blockedText(contentText(result.blocks));
  if (blocked) throw await refused(blocked);
  const { blocks, leftOut } = await keepPictures(
    env.SNAPSHOTS,
    library.userId,
    item.id,
    result.blocks,
    taken,
  );
  // A page whose metadata says it is an audio file (a podcast episode) or a video is one.
  const media = await pageMedia(env.SNAPSHOTS, library.userId, item, snapshot, { html, address });
  const type = result.type ?? (item.type === "article" ? (media?.kind ?? null) : null);
  const { enrich } = await library.recordContent(item.id, {
    blocks,
    extractor: result.extractor,
    quality: result.quality,
    trace: leftOut ? { ...result.trace, picturesLeftOut: leftOut } : result.trace,
    title: result.title,
    author: result.author,
    published: result.published,
    language: result.language,
    type,
  });
  // Video and audio are enriched once their transcript is in the content.
  const final = type ?? item.type;
  // A thread's linked articles become items of their own (decision 14).
  if (final === "tweet")
    await saveThreadArticles(env, library, item.id, blocks, result.links, deps.followLink);
  // One that plays nothing the app can hear has no transcript to wait for (decision 1894).
  if ((final === "video" || final === "audio") && canBeHeard(item, snapshot, media, blocks))
    await sendTranscribe(env, library, item.id);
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
    const snapshot = await library.getSnapshot(itemId);
    const heard =
      snapshot &&
      canBeHeard(
        item,
        snapshot,
        await pageMedia(env.SNAPSHOTS, library.userId, item, snapshot),
        (await library.getContent(itemId))?.blocks,
      );
    if (heard && (await library.jobStatus(itemId, "transcribe")) === null)
      await sendTranscribe(env, library, itemId);
    await queueBodyWork(env, library, itemId);
    if (!heard) await enrichWhenHeard(env, library, itemId);
    return;
  }
  await queueBodyWork(env, library, itemId);
  await enrichWhenHeard(env, library, itemId);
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
        { maxTokens: REPAIR_MAX_TOKENS, whole: true },
      ),
    );
}

/** Most characters of a text file that become an item's text. */
const MAX_TEXT = 1_000_000;

/**
 * A text file's words: as its mark says, else UTF-8, else the Western encoding of older files. A
 * file named as a text that is none fails with a sentence.
 */
export function textOf(bytes: Uint8Array): string {
  if (isBinary(bytes.subarray(0, 1024)))
    throw new StageSkipped("This file is not a text, whatever its name says.");
  const [a, b] = bytes;
  if (a === 0xff && b === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (a === 0xfe && b === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** A paragraph whose lines are laid out in columns (a table, a drawing) keeps its spaces. */
export function asLaidOut(block: Block): Block {
  if (block.type !== "paragraph") return block;
  const text = inlineText(block.content);
  const lines = text.split("\n");
  const columns = lines.filter((line) => /\S(?: {3,}|\t+)\S|[|+]-{2,}|-{2,}[|+]/.test(line)).length;
  return lines.length > 1 && columns >= 2 && columns >= lines.length / 2
    ? { type: "code", language: null, text }
    : block;
}

/** What a text or Markdown file holds, as an item's content. No model reads it. */
function textContent(text: string, markdown: boolean, name: string) {
  const kept = text.slice(0, MAX_TEXT).replace(/\r\n?/g, "\n");
  const blocks = markdown ? markdownToBlocks(kept) : textBlocks(kept).map(asLaidOut);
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
