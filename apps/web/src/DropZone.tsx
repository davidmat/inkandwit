import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Api } from "./api";
import { canSave, describe, dropped, onlyItem, saveAll, stepLine } from "./capture";
import { notify } from "./notify";

/** The notice of a drop: its result takes the place of "Saving…". */
const DROP = "drop";

/**
 * Drag and drop onto a page (decision 209): dragging a link, a list of links or a file over it
 * shows a full-page overlay, and releasing saves. On a Collection, what is saved is also added to
 * it.
 */
export function DropZone({
  api,
  collection,
  onSaved,
  children,
}: {
  api: Api;
  /** Dropping here also adds to this Collection. */
  collection?: { id: string; name: string };
  onSaved?: () => void;
  children: ReactNode;
}) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);

  useEffect(() => {
    const enter = (e: DragEvent) => {
      if (!canSave(e.dataTransfer)) return;
      e.preventDefault();
      depth.current++;
      setOver(true);
    };
    const overPage = (e: DragEvent) => {
      if (!canSave(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const leave = () => {
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setOver(false);
    };
    const drop = async (e: DragEvent) => {
      if (!e.dataTransfer || !canSave(e.dataTransfer)) return;
      e.preventDefault();
      depth.current = 0;
      setOver(false);
      const what = dropped(e.dataTransfer);
      if (!what.links.length && !what.files.length) return;
      // One notice (decision 827): "Saving…" while it goes, then what came of it in its place.
      // What could not be saved stays to be read; the rest leaves by itself.
      notify({ name: DROP, text: "Saving…", stays: true });
      const outcome = await saveAll(
        api,
        what.links,
        what.files,
        collection?.id,
        undefined,
        (...step) => void notify({ name: DROP, text: stepLine(...step), stays: true }),
      );
      const item = onlyItem(outcome);
      notify({
        name: DROP,
        text: describe(outcome),
        stays:
          outcome.saved.length + outcome.kept.length === 0 ||
          outcome.failed.length > 0 ||
          outcome.skipped.length > 0 ||
          outcome.tooLarge.length > 0,
        ...(item ? { link: { label: "Open it", href: item } } : {}),
      });
      onSaved?.();
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", overPage);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", overPage);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [api, collection?.id, onSaved]);

  return (
    <>
      {children}
      {over ? (
        <div className="drop-overlay" data-testid="drop-overlay" aria-hidden="true">
          <p>
            {collection ? `Drop to save to “${collection.name}”` : "Drop to save to your Library"}
          </p>
        </div>
      ) : null}
    </>
  );
}
