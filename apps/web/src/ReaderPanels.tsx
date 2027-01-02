/** The panels beside what they are about in an item's text (decision 362). */
import type { Highlight, Item, Note } from "@library/schema";
import { useCallback, useState } from "react";
import type { Api } from "./api";
import { libraryChanged } from "./events";
import { CaptureView, CopyQuote, type MarkActions, PlayButton } from "./ItemMarks";
import { hostOf } from "./Library";
import { NoteEditor } from "./NoteEditor";
import { Popover } from "./Popover";

/** No anchor: the panel sits at the bottom of the window. */
const AT_THE_BOTTOM = () => null;

/** Where the selection is on screen: its last line, where the pointer or finger ended. */
function selectionAnchor(): DOMRect | null {
  const selected = document.getSelection();
  if (!selected || selected.rangeCount === 0 || selected.isCollapsed) return null;
  const rects = selected.getRangeAt(0).getClientRects?.();
  return rects?.length ? (rects[rects.length - 1] as DOMRect) : null;
}

export function SelectionPanel({
  byTouch,
  onHighlight,
}: {
  byTouch: boolean;
  onHighlight: (withNote: boolean) => void;
}) {
  return (
    <Popover anchor={byTouch ? AT_THE_BOTTOM : selectionAnchor} role="toolbar" label="Selection">
      <button
        type="button"
        className="primary"
        aria-keyshortcuts="h"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onHighlight(false)}
      >
        Highlight
      </button>
      <button
        type="button"
        aria-label="Highlight and add note"
        aria-keyshortcuts="Shift+H"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onHighlight(true)}
      >
        Add note
      </button>
    </Popover>
  );
}

/** An image in the text that was pressed, offered for capture (decision 217). */
export interface ImageTarget {
  src: string;
  alt: string;
  element: HTMLElement;
}

export function ImagePanel({
  target,
  onCapture,
  onClose,
}: {
  target: ImageTarget;
  onCapture: (withNote: boolean) => void;
  onClose: () => void;
}) {
  return (
    <Popover
      anchor={() => target.element.getBoundingClientRect()}
      role="toolbar"
      label="Image"
      takeFocus
      onDismiss={onClose}
    >
      <button type="button" className="primary" onClick={() => onCapture(false)}>
        Capture image
      </button>
      <button type="button" onClick={() => onCapture(true)}>
        Capture and add note
      </button>
      <button type="button" onClick={onClose}>
        Cancel
      </button>
    </Popover>
  );
}

/** A link in the text that was pressed: add it to the Library, or open it (decision 362). */
export interface LinkTarget {
  url: string;
  element: HTMLElement;
}

export function LinkPanel({
  api,
  target,
  onClose,
}: {
  api: Api;
  target: LinkTarget;
  onClose: () => void;
}) {
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  async function save() {
    setState("saving");
    try {
      await api.save(target.url);
      libraryChanged();
      setState("saved");
    } catch {
      setState("failed");
    }
  }
  return (
    <Popover
      anchor={() => target.element.getBoundingClientRect()}
      role="toolbar"
      label="Link"
      takeFocus
      onDismiss={onClose}
    >
      <span className="popover-about" title={target.url}>
        {hostOf(target.url)}
      </span>
      {/* The button stays when the link is added, so the keyboard's focus stays in the panel. */}
      <button
        type="button"
        className="primary"
        aria-disabled={state === "saving" || state === "saved"}
        onClick={() => {
          if (state === "idle" || state === "failed") void save();
        }}
      >
        <span aria-live="polite">
          {state === "saving"
            ? "Adding…"
            : state === "saved"
              ? "Added to your Library"
              : state === "failed"
                ? "Try again"
                : "Add to Library"}
        </span>
      </button>
      <a
        className="button"
        href={target.url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={onClose}
      >
        Open in new tab
      </a>
      {state === "failed" ? <span role="alert">Could not add it.</span> : null}
    </Popover>
  );
}

export function HighlightPanel({
  api,
  item,
  highlight,
  note,
  noteFirst,
  standsAt,
  actions,
  onClose,
}: {
  api: Api;
  item: Item;
  highlight: Highlight;
  note: Note | null;
  /** Opened with "Highlight and add note": the note's field is open at once. */
  noteFirst: boolean;
  /** Where the highlight is in the text or on its page. */
  standsAt: (highlight: Highlight) => HTMLElement | null;
  actions: MarkActions;
  onClose: () => void;
}) {
  const anchor = useCallback(
    () => standsAt(highlight)?.getBoundingClientRect() ?? null,
    [standsAt, highlight],
  );
  return (
    <Popover
      anchor={anchor}
      role="dialog"
      label="Highlight"
      takeFocus
      // A press elsewhere closes it, unless a note is being written in it.
      onDismiss={() => {
        if (!document.querySelector(".popover textarea")) onClose();
      }}
    >
      <div className="popover-body">
        {highlight.capture ? (
          <CaptureView api={api} highlight={highlight} item={item} />
        ) : (
          // Shown only while the panel is not next to its mark (a PDF page that is not drawn,
          // a highlight that found no place in the text): the stylesheet hides it otherwise.
          <blockquote className="popover-quote">{highlight.quote}</blockquote>
        )}
        <PlayButton highlight={highlight} play={actions.play} />
        <NoteEditor
          key={highlight.id}
          note={note}
          startEditing={noteFirst}
          label="Add note"
          onSave={(body) => actions.saveNote("highlight", highlight.id, note, body)}
          onRemove={async () => {
            if (note) await actions.removeNote(note);
          }}
        />
        {highlight.quote ? <CopyQuote quote={highlight.quote} item={item} /> : null}
        <button type="button" onClick={() => void actions.removeHighlight(highlight.id)}>
          {highlight.capture ? "Delete capture" : "Delete highlight"}
        </button>
      </div>
    </Popover>
  );
}
