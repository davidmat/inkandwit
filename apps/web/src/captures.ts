/**
 * Captures: a picture of the text, a region of a PDF's page, a moment of a video (decision 217).
 * Each becomes a highlight of its own.
 */
import { PdfView } from "@library/reader";
import type { CreateCapture, Highlight } from "@library/schema";
import { type RefObject, useRef, useState } from "react";
import type { Api } from "./api";
import type { MediaHandle } from "./Media";
import { notify } from "./notify";
import type { ImageTarget } from "./ReaderPanels";
import type { View } from "./reading-place";

export function useCaptures({
  api,
  itemId,
  viewRef,
  mediaRef,
  onMade,
  fail,
}: {
  api: Api;
  itemId: string;
  viewRef: RefObject<View | null>;
  /** The item's own player. */
  mediaRef: RefObject<MediaHandle | null>;
  /** A capture was kept; its panel opens when a note was asked for with it. */
  onMade: (made: Highlight, withNote: boolean) => void;
  fail: (e: unknown) => void;
}) {
  /** A picture in the text that was pressed, offered for capture. */
  const [imageTarget, setImageTarget] = useState<ImageTarget | null>(null);
  const [capturingRegion, setCapturingRegion] = useState(false);
  /** Captures a moment of a video in the text, for the text's own view. */
  const captureMomentOf = useRef<(src: string, at: number) => Promise<void>>(async () => {});

  async function capture(body: CreateCapture, withNote = false) {
    try {
      const created = await api.createCapture(itemId, body);
      onMade(created.highlight, withNote);
    } catch (e) {
      fail(e);
    }
  }

  async function captureImage(withNote: boolean) {
    if (!imageTarget) return;
    const { src, alt } = imageTarget;
    setImageTarget(null);
    await capture({ kind: "image", source: src, alt }, withNote);
  }

  function toggleRegionCapture() {
    const view = viewRef.current;
    if (!(view instanceof PdfView)) return;
    if (capturingRegion) {
      view.cancelRegion();
      setCapturingRegion(false);
      return;
    }
    setCapturingRegion(true);
    view.captureRegion(
      (rect, image) => {
        setCapturingRegion(false);
        if (!image) {
          notify({
            name: "reader-failed",
            text: "That page is not drawn yet. Scroll it into view and try again.",
          });
          return;
        }
        void capture({ kind: "pdf_region", rect, image });
      },
      () => setCapturingRegion(false),
    );
  }

  async function captureMoment() {
    const player = mediaRef.current;
    if (!player) return;
    const at = Math.max(0, player.position());
    const image = await player.frame();
    await capture({ kind: "video_moment", at, ...(image ? { image } : {}) });
  }
  captureMomentOf.current = (src, at) => capture({ kind: "video_moment", src, at });

  return {
    imageTarget,
    setImageTarget,
    captureImage,
    capturingRegion,
    toggleRegionCapture,
    captureMoment,
    captureMomentOf,
  };
}
