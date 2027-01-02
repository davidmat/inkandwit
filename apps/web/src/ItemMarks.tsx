/** What the member marked and wrote in an item: its captures, its highlights and its notes. */
import { formatTime } from "@library/reader/text";
import type { Highlight, Item, Note } from "@library/schema";
import { useState } from "react";
import { useAction } from "./action";
import type { Api } from "./api";
import { copyText } from "./clipboard";
import { marked } from "./events";
import { Menu } from "./Layout";
import { NoteEditor } from "./NoteEditor";

const CAPTURE_LABEL: Record<Highlight["kind"], string> = {
  text: "Highlight",
  image: "Image",
  pdf_region: "PDF region",
  video_moment: "Video moment",
};

/** Changes to an item's notes and highlights, as the page makes them. */
export interface MarkActions {
  saveNote: (
    targetType: Note["targetType"],
    targetId: string,
    existing: Note | null,
    body: string,
  ) => Promise<void>;
  removeNote: (note: Note) => Promise<void>;
  removeHighlight: (id: string) => Promise<void>;
  /** Plays what a highlight was said or seen in. */
  play: (id: string, seconds: number) => void;
}

/** A passage with where it is from: the title and the original address on a line of their own. */
export function withSource(quote: string, item: Pick<Item, "title" | "url">): string {
  const source = [item.title, item.url.startsWith("upload:") ? null : item.url]
    .filter(Boolean)
    .join(": ");
  return source ? `${quote}\n${source}` : quote;
}

/** Copy, and Copy with source (#890): a passage for a message, or for a text of one's own. */
export function CopyQuote({ quote, item }: { quote: string; item: Pick<Item, "title" | "url"> }) {
  return (
    <>
      <button type="button" onClick={() => void copyText(quote, "Copied.")}>
        Copy
      </button>
      <button
        type="button"
        onClick={() => void copyText(withSource(quote, item), "Copied with its source.")}
      >
        Copy with source
      </button>
    </>
  );
}

export function PlayButton({
  highlight: h,
  play,
}: {
  highlight: Highlight;
  play: MarkActions["play"];
}) {
  const at = h.capture?.at ?? h.time?.start;
  if (at === undefined || at === null) return null;
  return (
    <button type="button" aria-label={`Play from ${formatTime(at)}`} onClick={() => play(h.id, at)}>
      ▶ {formatTime(at)}
    </button>
  );
}

/** Asks for a description that could not be made once more (decision 1899); the page then follows. */
function DescribeAgain({ api, highlight: h }: { api: Api; highlight: Highlight }) {
  const { run, busy } = useAction({ name: "reader-failed" });
  return (
    <button
      type="button"
      className="small"
      disabled={busy}
      onClick={() =>
        void run(async () => {
          await api.describeCapture(h.id);
          marked(h.itemId);
        })
      }
    >
      Describe again
    </button>
  );
}

/** What a capture shows: its image, its description, and the text that goes with it. */
export function CaptureView({
  api,
  highlight: h,
  item,
}: {
  api: Api;
  highlight: Highlight;
  item: Item | null;
}) {
  const c = h.capture;
  if (!c) return null;
  return (
    <>
      <p className="capture-kind">{CAPTURE_LABEL[h.kind]}</p>
      {c.mediaType ? (
        <img
          className="capture-media"
          src={api.captureMediaUrl(h.id)}
          alt={c.description ?? h.quote ?? CAPTURE_LABEL[h.kind]}
          loading="lazy"
        />
      ) : null}
      <p data-testid="capture-description">
        {c.description ??
          (c.descriptionStatus === "pending"
            ? "Describing…"
            : c.descriptionStatus === "skipped"
              ? item?.doNotProcess || h.kind !== "video_moment"
                ? "Not described: this item is never sent to a model."
                : "Not described: the app cannot see this video."
              : "No description could be made.")}
      </p>
      {c.descriptionStatus === "failed" && !item?.doNotProcess ? (
        <DescribeAgain api={api} highlight={h} />
      ) : null}
      {h.quote ? (
        <blockquote style={{ whiteSpace: "pre-wrap", margin: 0 }}>{h.quote}</blockquote>
      ) : null}
    </>
  );
}

/**
 * Highlights and notes, in the item's details. A row is what the owner marked or wrote, and one
 * quiet menu (decision 835): pressing a quote shows it in the text, as a row's title opens its
 * item, and what changes the row (a note added, edited or removed, the highlight deleted) is
 * behind More.
 */
export function ItemMarks({
  api,
  item,
  highlights,
  notes,
  onShow,
  actions,
}: {
  api: Api;
  item: Item;
  highlights: Highlight[];
  notes: Note[];
  /** Shows a highlight in the text or on its page. */
  onShow: (id: string) => void;
  actions: MarkActions;
}) {
  /** The row whose note field is open: a highlight's id, or a note's own. */
  const [noting, setNoting] = useState<string | null>(null);
  const itemNotes = notes.filter((n) => n.targetType === "item");
  const { saveNote, removeHighlight, play } = actions;
  const removeNote = async (note: Note) => {
    await actions.removeNote(note);
    // The row's field goes with its note: left open it would stand empty and offer to save
    // the note that was just removed. A highlight's row is open under the highlight's id.
    setNoting((open) => (open === note.id || open === note.targetId ? null : open));
  };
  return (
    <section aria-label="Highlights and notes" className="item-marks rail-section">
      <h2 className="rail-heading">Highlights and notes</h2>
      <h3>Notes on this item</h3>
      <ul aria-label="Item notes" className="rail-list">
        {itemNotes.map((note) => (
          <li key={note.id} id={`note-${note.id}`} className="mark-row">
            <div className="mark-what">
              <NoteEditor
                note={note}
                label="Add note"
                editing={noting === note.id}
                onEditing={(on) => setNoting(on ? note.id : null)}
                onSave={(body) => saveNote("item", item.id, note, body)}
              />
            </div>
            <Menu label="More for this note">
              <button type="button" onClick={() => setNoting(note.id)}>
                Edit note
              </button>
              <button type="button" className="danger" onClick={() => void removeNote(note)}>
                Remove note
              </button>
            </Menu>
          </li>
        ))}
      </ul>
      <NoteEditor
        key={`new-${itemNotes.length}`}
        note={null}
        label="Add a note to this item"
        onSave={(body) => saveNote("item", item.id, null, body)}
      />
      <h3>Highlights</h3>
      {highlights.length === 0 ? (
        <p className="muted">
          No highlights yet. Select text to highlight it
          {item.type === "pdf"
            ? ", or capture a region of a page"
            : item.type === "video"
              ? ", or capture a moment of the video"
              : ", or press an image to capture it"}
          .
        </p>
      ) : (
        <ol aria-label="Highlights" className="rail-list">
          {highlights.map((h) => {
            const note =
              notes.find((n) => n.targetType === "highlight" && n.targetId === h.id) ?? null;
            return (
              <li key={h.id} id={`highlight-${h.id}`} className="mark-row">
                <div className="mark-what">
                  {h.capture ? (
                    <CaptureView api={api} highlight={h} item={item} />
                  ) : h.kind === "text" && h.position !== null ? (
                    <blockquote>
                      <button
                        type="button"
                        className="quote-link"
                        title="Show in text"
                        onClick={() => onShow(h.id)}
                      >
                        {h.quote}
                      </button>
                    </blockquote>
                  ) : (
                    <blockquote>{h.quote}</blockquote>
                  )}
                  {h.kind === "text" && h.position === null && (
                    <p className="mark-lost">Not found in the current text of this item.</p>
                  )}
                  <NoteEditor
                    note={note}
                    label="Add note"
                    editing={noting === h.id}
                    onEditing={(on) => setNoting(on ? h.id : null)}
                    onSave={(body) => saveNote("highlight", h.id, note, body)}
                  />
                  <PlayButton highlight={h} play={play} />
                  {h.kind === "pdf_region" && (
                    <button type="button" onClick={() => onShow(h.id)}>
                      Show on the page
                    </button>
                  )}
                </div>
                <Menu label="More for this highlight">
                  {h.quote ? <CopyQuote quote={h.quote} item={item} /> : null}
                  <button type="button" onClick={() => setNoting(h.id)}>
                    {note ? "Edit note" : "Add note"}
                  </button>
                  {note ? (
                    <button type="button" className="danger" onClick={() => void removeNote(note)}>
                      Remove note
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="danger"
                    onClick={() => void removeHighlight(h.id)}
                  >
                    {h.capture ? "Delete capture" : "Delete highlight"}
                  </button>
                </Menu>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
