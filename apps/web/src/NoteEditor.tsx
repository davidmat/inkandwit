import type { Note } from "@library/schema";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { isWaiting } from "./outbox";

/**
 * Adds, edits and removes one note.
 *
 * Where the row the note stands in has a menu of its own (a highlight in the reader's details),
 * the row holds "Add note" and "Remove note": it says when the field is open (`editing`) and is
 * told when that changes (`onEditing`), and the editor then draws no buttons of its own while the
 * note is only shown.
 */
export function NoteEditor({
  note,
  label,
  onSave,
  onRemove,
  startEditing = false,
  editing: asked,
  onEditing,
}: {
  note: Note | null;
  label: string;
  onSave: (body: string) => Promise<void>;
  onRemove?: (() => Promise<void>) | undefined;
  /** Open with the note field ready ("Highlight and add note"). */
  startEditing?: boolean;
  /** The row decides when the field is open, and has the buttons that ask for it. */
  editing?: boolean;
  onEditing?: (editing: boolean) => void;
}) {
  const led = asked !== undefined;
  const [own, setOwn] = useState(startEditing && !note);
  const editing = led ? asked : own;
  const setEditing = (on: boolean) => (led ? onEditing?.(on) : setOwn(on));
  const [body, setBody] = useState(note?.body ?? "");
  const [busy, setBusy] = useState(false);

  useEffect(() => setBody(note?.body ?? ""), [note]);

  // The field appears only when the owner asks for it, so it takes focus: typing must never fall
  // through to the page's shortcuts (`n` opened Add in acceptance round 1).
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (editing) field.current?.focus();
  }, [editing]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!body.trim() || busy) return;
    // The field closes only once the note is saved: a failed save (shown by the page) keeps what
    // was typed, and a second press while saving does nothing (#274).
    setBusy(true);
    try {
      await onSave(body.trim());
      setEditing(false);
    } catch {
      // The page says what went wrong.
    } finally {
      setBusy(false);
    }
  }

  if (!editing && led)
    return note ? (
      <div className="note-actions">
        <p className="note-body">{note.body}</p>
        {isWaiting(note.id) ? <p className="waiting-label">Waiting to be sent</p> : null}
      </div>
    ) : null;
  if (!editing)
    return (
      <div className="note-actions">
        {note && <p className="note-body">{note.body}</p>}
        {note && isWaiting(note.id) ? <p className="waiting-label">Waiting to be sent</p> : null}
        <button type="button" onClick={() => setEditing(true)}>
          {note ? "Edit note" : label}
        </button>
        {note && onRemove && (
          <button type="button" onClick={() => void onRemove().catch(() => {})}>
            Remove note
          </button>
        )}
      </div>
    );
  return (
    <form onSubmit={submit}>
      <textarea
        ref={field}
        aria-label="Note"
        value={body}
        rows={3}
        onChange={(e) => setBody(e.target.value)}
        style={{ width: "100%", font: "inherit" }}
      />
      <button type="submit" disabled={busy}>
        Save note
      </button>
      <button
        type="button"
        onClick={() => {
          setBody(note?.body ?? "");
          setEditing(false);
        }}
      >
        Cancel
      </button>
    </form>
  );
}
