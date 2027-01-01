/**
 * What the member marked, shown in the text: their highlights, the pictures they captured, and a
 * capture's description once it is made.
 */
import { hideVideoPoster, markCaptured, PdfView } from "@library/reader";
import type { Highlight, Item, ItemContent, Note } from "@library/schema";
import { type RefObject, useEffect } from "react";
import type { Api } from "./api";
import { onMarked } from "./events";
import { OUTBOX_SENT } from "./outbox";
import type { View } from "./reading-place";

/** How often captures still being described are checked again, and for how long. */
export const CAPTURE_POLL_MS = 5000;
const CAPTURE_POLLS = 12;

export function useShownMarks({
  api,
  itemId,
  item,
  article,
  viewRef,
  drawn: viewReady,
  content,
  highlights,
  notes,
  setHighlights,
  setNotes,
}: {
  api: Api;
  itemId: string;
  item: Item | null;
  article: RefObject<HTMLElement | null>;
  viewRef: RefObject<View | null>;
  /** Changes when the text is drawn. */
  drawn: unknown;
  content: ItemContent | null;
  highlights: Highlight[];
  notes: Note[];
  setHighlights: (highlights: Highlight[]) => void;
  setNotes: (notes: Note[]) => void;
}): void {
  const isPdf = item?.type === "pdf";
  // A saved YouTube page's poster is hidden: the player above the content already shows the video.
  const itemType = item?.type ?? null;
  const itemUrl = item?.url ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: viewReady is when the view exists
  useEffect(() => {
    const root = article.current;
    if (root && itemType && itemUrl) hideVideoPoster(root, { type: itemType, url: itemUrl });
  }, [itemType, itemUrl, content, viewReady]);

  // Changes made offline were sent: the highlights and notes take their real ids (decision 484).
  // Or the browser's agent marked the item, or one of its marks was undone (decision 1864).
  useEffect(() => {
    const reload = () =>
      void api.listHighlights(itemId).then(
        (annotations) => {
          setHighlights(annotations.highlights);
          setNotes(annotations.notes);
        },
        () => {},
      );
    window.addEventListener(OUTBOX_SENT, reload);
    const deaf = onMarked(itemId, reload);
    return () => {
      window.removeEventListener(OUTBOX_SENT, reload);
      deaf();
    };
  }, [api, itemId, setHighlights, setNotes]);

  // Images the owner captured are marked in the content.
  // biome-ignore lint/correctness/useExhaustiveDependencies: viewReady is when the view exists
  useEffect(() => {
    const root = article.current;
    if (!root || isPdf) return;
    const sources = highlights.flatMap((h) =>
      h.kind === "image" && h.capture?.source ? [h.capture.source] : [],
    );
    markCaptured(root, sources);
  }, [highlights, content, viewReady, isPdf]);

  // Captures are described in the background: look again until their descriptions are in.
  const describing = highlights.some((h) => h.capture?.descriptionStatus === "pending");
  useEffect(() => {
    if (!describing) return;
    let polls = 0;
    const timer = setInterval(() => {
      if (++polls > CAPTURE_POLLS) return clearInterval(timer);
      api
        .listHighlights(itemId)
        .then((annotations) => setHighlights(annotations.highlights))
        .catch(() => {});
    }, CAPTURE_POLL_MS);
    return () => clearInterval(timer);
  }, [api, itemId, describing, setHighlights]);

  // Show highlights; those with a note are marked. Runs again once the content is rendered.
  // biome-ignore lint/correctness/useExhaustiveDependencies: viewReady is when the view exists
  useEffect(() => {
    const noted = new Set(notes.filter((n) => n.targetType === "highlight").map((n) => n.targetId));
    const view = viewRef.current;
    if (view instanceof PdfView)
      view.setHighlights(
        highlights.flatMap((h) =>
          h.rects ? [{ id: h.id, rects: h.rects, hasNote: noted.has(h.id) }] : [],
        ),
      );
    else
      view?.setHighlights(
        highlights.flatMap((h) =>
          h.position ? [{ id: h.id, position: h.position, hasNote: noted.has(h.id) }] : [],
        ),
      );
  }, [highlights, notes, content, viewReady]);
}
