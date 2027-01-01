/**
 * The pipeline stage `picture` (docs/mixed-media.md, step 5; decisions 1064 to 1066): what one
 * figure in an item's body shows, put into its block. Its job is a `visual` job whose target is
 * the picture; the item's own visual pass has none.
 */
import { admits, BudgetRefused, DESCRIBE_FIGURE_INSTRUCTIONS, type Models } from "@library/ai";
import { inlinesText } from "@library/reader/text";
import type { ImageBlock, Item } from "@library/schema";
import { effectiveConfig } from "./ai";
import { drawingMarkup, isFigure, picturesOf } from "./body-media";
import { REFUSED } from "./body-transcripts";
import { fairUseLevel } from "./fair-use";
import type { Library } from "./library";
import { StageSkipped } from "./media";
import {
  ASSET_PATH,
  CaptureError,
  drawingContext,
  fetchImage,
  imageIn,
  isVisionType,
} from "./media-captures";
import type { PipelineMessage } from "./pipeline";
import { workedOnce } from "./shared-work";
import { sha256Hex } from "./util";
import { fileFailure } from "./what-came";

/** The describe model and its fallback, as a shared key names them. */
async function describedBy(env: Parameters<typeof effectiveConfig>[0]): Promise<string> {
  const { describe } = await effectiveConfig(env);
  return `${describe?.model ?? ""}|${describe?.fallback ?? ""}`;
}

/** Figures of one item that are described, all without being asked for. */
export const AUTOMATIC_DESCRIPTIONS = 4;

/**
 * What names a picture in its job and its message: a digest of its address, because a drawing's
 * address is the drawing itself, longer than a queue message may be.
 */
export const pictureTarget = (src: string): Promise<string> => sha256Hex(src);

/**
 * A figure as the model is given it: an image, or the markup of a drawing. Null when it cannot be
 * described: its site does not give it, or it is no PNG, JPEG, GIF or WebP of at most 8 MB. A
 * failure that may pass is thrown, for the queue to try again.
 */
async function pictureAt(
  env: Pick<Env, "SNAPSHOTS">,
  library: Library,
  item: Item,
  src: string,
  fetchFile: (url: string) => Promise<Response>,
): Promise<{
  image: { mediaType: string; data: Uint8Array } | null;
  markup: string | null;
} | null> {
  const markup = drawingMarkup(src);
  if (markup) return { image: null, markup };
  try {
    let read: Awaited<ReturnType<typeof imageIn>>;
    // A book's picture is in the library already.
    if (ASSET_PATH.test(src)) read = await fetchImage(env, library.userId, item.id, src);
    else {
      const response = await fetchFile(src);
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if (REFUSED.has(response.status)) return null;
        throw fileFailure(src, response);
      }
      read = await imageIn(response);
    }
    if (!isVisionType(read.mediaType)) return null;
    return { image: { mediaType: read.mediaType, data: read.bytes }, markup: null };
  } catch (error) {
    // No picture a model can read, or an address on no public host.
    if (error instanceof CaptureError || error instanceof StageSkipped) return null;
    throw error;
  }
}

/** What the model is told about the figure, beside the figure itself. */
function contextOf(item: Item, block: ImageBlock, markup: string | null): string {
  const caption = inlinesText(block.caption ?? []).trim();
  return [
    `A figure in: ${item.title ?? item.url}`,
    markup ? drawingContext(markup) : null,
    caption ? `Its caption:\n${caption.slice(0, 2000)}` : null,
    block.alt.trim() ? `Its alt text: ${block.alt.trim()}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Describes the figure `target` names and puts the description in the item's content. Nothing of
 * the picture is kept. One that cannot be described ends its job all the same: it lacks nothing it
 * had, and is not tried again.
 */
export async function describePicture(
  env: Pick<Env, "DB" | "SNAPSHOTS" | "SHARED" | "WORKLOADS">,
  library: Library,
  models: Models,
  item: Item,
  target: string,
  fetchFile: (url: string) => Promise<Response>,
): Promise<void> {
  // Marked, or moved off the Reading shelf, since it was queued.
  if (item.doNotProcess || item.shelf !== "reading")
    return library.forgetJob(item.id, "visual", target);
  const content = await library.getContent(item.id);
  let block: ImageBlock | undefined;
  for (const figure of picturesOf(content?.blocks ?? []).filter(isFigure))
    if ((await pictureTarget(figure.src)) === target) {
      block = figure;
      break;
    }
  const done = () => library.jobDone(item.id, "visual", Date.now(), target).run();
  if (!block || block.description) {
    await done();
    return;
  }
  // Optional work, asked before a picture is fetched for nothing; the call asks again.
  if (!admits(await fairUseLevel(env.DB, library.userId), "optional"))
    return library.forgetJob(item.id, "visual", target);
  const picture = await pictureAt(env, library, item, block.src, fetchFile);
  if (!picture) {
    await done();
    return;
  }
  let description: string;
  const context = contextOf(item, block, picture.markup);
  try {
    // A figure of a public page is described once for everybody (decision 999): the same
    // picture, told the same about it, by the same model.
    description = await workedOnce(
      env,
      "describe",
      { origin: await library.origin(item.id), url: item.url },
      [
        target,
        await sha256Hex(picture.image?.data ?? picture.markup ?? ""),
        await sha256Hex(`${DESCRIBE_FIGURE_INSTRUCTIONS}\n${context}`),
        // With its fallback, whose answer it may be.
        await describedBy(env),
      ],
      () => models.describe(picture.image, DESCRIBE_FIGURE_INSTRUCTIONS, context, "optional"),
      // A model that said nothing is asked again by the next to save the page.
      (said) => said.trim().length > 0,
    );
  } catch (error) {
    if (!(error instanceof BudgetRefused)) throw error;
    return library.forgetJob(item.id, "visual", target);
  }
  description = description.replace(/\s+/g, " ").trim();
  if (!description) throw new Error("the image model gave no description");
  await library.recordDescription(item.id, block.src, target, description);
}

/**
 * Queues the descriptions of the first four figures of an item on the Reading shelf, each once
 * (decision 1064). From 80% of the allowance none is queued.
 */
export async function queueDescriptions(
  env: Pick<Env, "DB" | "INGEST">,
  library: Library,
  itemId: string,
): Promise<void> {
  const content = await library.getContent(itemId);
  const seen = new Set<string>();
  const figures = picturesOf(content?.blocks ?? [])
    .filter((block) => isFigure(block) && !seen.has(block.src) && seen.add(block.src))
    .slice(0, AUTOMATIC_DESCRIPTIONS)
    .filter((block) => !block.description);
  if (!figures.length) return;
  const item = await library.getItem(itemId);
  if (item?.shelf !== "reading" || item.doNotProcess) return;
  if (!admits(await fairUseLevel(env.DB, library.userId), "optional")) return;
  for (const { src } of figures) {
    const picture = await pictureTarget(src);
    // Described, given up or under way once already.
    if ((await library.jobStatus(itemId, "visual", picture)) !== null) continue;
    await library.jobRow(itemId, "visual", "queued", Date.now(), picture).run();
    await env.INGEST.send({
      stage: "picture",
      userId: library.userId,
      itemId,
      picture,
    } satisfies PipelineMessage);
  }
}
