/** What the reader does around an item's text, the same in the web app and the iPhone app. */
import type { Item } from "@library/schema";
import { youtubeVideoId } from "@library/schema/urls";

/** The address the text has for a picture, also where the app loads it from a place of its own. */
export const sourceOf = (img: HTMLImageElement): string =>
  img.dataset.source ?? img.getAttribute("src") ?? "";

/** Whether an image element in the reader shows the image a capture was taken from. */
export function showsSource(img: HTMLImageElement, source: string): boolean {
  const src = sourceOf(img);
  return (
    src === source || img.src === source || (source.startsWith("/") && img.src.endsWith(source))
  );
}

/** Marks the images these captures were taken from. */
export function markCaptured(root: HTMLElement, sources: string[]): void {
  for (const img of Array.from(root.querySelectorAll<HTMLImageElement>(".reader-image img")))
    img.closest(".reader-image")?.classList.toggle(
      "captured",
      sources.some((source) => showsSource(img, source)),
    );
}

/**
 * A saved YouTube page's content opens with the video's poster ("Watch on YouTube") and a line
 * naming its channel. The item page shows the player and the author above the content, so both
 * would be there twice: they are hidden, like a repeated title.
 */
export function hideVideoPoster(root: HTMLElement, item: Pick<Item, "type" | "url"> | null) {
  if (item?.type !== "video") return;
  let videoId: string | null = null;
  try {
    videoId = youtubeVideoId(new URL(item.url));
  } catch {
    return;
  }
  if (!videoId) return;
  const poster = root.querySelector<HTMLElement>(":scope > figure.reader-image");
  const image = poster?.querySelector("img");
  if (!poster || !image || !sourceOf(image).includes(`/vi/${videoId}/`)) return;
  poster.setAttribute("hidden", "");
  const byline = poster.nextElementSibling;
  if (byline?.tagName === "P" && /^Video by /.test(byline.textContent ?? ""))
    byline.setAttribute("hidden", "");
}
