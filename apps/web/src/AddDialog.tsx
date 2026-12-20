import { type DragEvent, type FormEvent, useEffect, useRef, useState } from "react";
import type { Api } from "./api";
import { describe, dropped, linksIn, saveAll } from "./capture";
import { Icon } from "./Icon";
import { useBackdropClose } from "./Layout";

/**
 * The Add dialog (decision 209): paste one or more links, or drop or choose PDF and EPUB files.
 * It replaces the sidebar's save field and the Library's upload control.
 */
export function AddDialog({
  api,
  onClose,
  initial = {},
}: {
  api: Api;
  onClose: () => void;
  /**
   * Filled in from outside: links shared to `/share` (saved only when the owner presses Save,
   * decision 487), or files the app was asked to open (saved at once, decision 488).
   */
  initial?: { text?: string; files?: File[]; save?: boolean };
}) {
  const [text, setText] = useState(initial.text ?? "");
  const [files, setFiles] = useState<File[]>(initial.files ?? []);
  const [skipped, setSkipped] = useState<string[]>([]);
  const saveButton = useRef<HTMLButtonElement>(null);
  const saved = useRef(false);
  // What it was opened with, read once when it opens.
  const opened = useRef(initial);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [toReference, setToReference] = useState(false);
  const [over, setOver] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const links = linksIn(text);

  const form = useRef<HTMLFormElement>(null);

  // Focus starts in the links field, stays in the dialog while it is open (Tab wraps), and goes
  // back to whatever opened it on close (milestone 15).
  // onClose is read through a ref so that a new function from the parent does not re-run this.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    // A shared link is ready to save: Save has focus, so one press saves it.
    const start = opened.current;
    if (start.text && linksIn(start.text).length) saveButton.current?.focus();
    else field.current?.focus();
    if (start.save && !saved.current) {
      saved.current = true;
      form.current?.requestSubmit();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
      if (e.key !== "Tab" || !form.current) return;
      const focusable = [
        ...form.current.querySelectorAll<HTMLElement>(
          "textarea, input:not(:disabled), button:not(:disabled), a[href]",
        ),
      ];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      // Focus outside the dialog's controls enters it at an end (#276).
      if (!focusable.includes(document.activeElement as HTMLElement)) {
        (e.shiftKey ? last : first)?.focus();
        e.preventDefault();
      } else if (e.shiftKey && document.activeElement === first) {
        last?.focus();
        e.preventDefault();
      } else if (!e.shiftKey && document.activeElement === last) {
        first?.focus();
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      opener?.focus?.();
    };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const outcome = await saveAll(api, links, files);
    setBusy(false);
    setResult(describe(outcome));
    setToReference(outcome.reference > 0);
    if (!outcome.failed.length) {
      setText("");
      setFiles([]);
      setSkipped([]);
    }
  }

  // A file that looks like one already listed is not added twice, and the owner is told (#276).
  function add(chosen: File[]) {
    const next = withNew(files, chosen);
    setFiles(next.files);
    setSkipped(next.skipped);
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    setOver(false);
    const what = dropped(event.dataTransfer);
    add(what.files);
    if (what.links.length)
      setText((current) => [current.trim(), ...what.links].filter(Boolean).join("\n"));
  }

  const count = links.length + files.length;
  // A click on the dimmed page closes the dialog (decision 830), unless that would lose something:
  // links that were typed, files that were chosen, a save under way. Escape and Close still do.
  const backdrop = useBackdropClose(() => {
    if (!busy && !text.trim() && files.length === 0) onClose();
  });
  return (
    // The dimmed page: Escape and Close are the keyboard's way.
    <div className="dialog-backdrop" {...backdrop}>
      <form
        ref={form}
        className="card focal add-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Add to your Library"
        onSubmit={submit}
        onDragEnter={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOver(true);
        }}
        onDragLeave={(e) => {
          e.stopPropagation();
          setOver(false);
        }}
        onDrop={onDrop}
      >
        <div className="dialog-head">
          <h2>Add to your Library</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <label>
          Links, one or more
          <textarea
            ref={field}
            rows={4}
            placeholder="Paste links: one per line, or a whole list"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setResult(null);
            }}
          />
        </label>
        <div className="drop-area" data-over={over ? "true" : undefined}>
          <span>Drop PDF or EPUB files here, or</span>{" "}
          <label className="upload">
            <span>choose files</span>
            <input
              type="file"
              accept=".pdf,.epub,application/pdf,application/epub+zip"
              multiple
              aria-label="Choose PDF or EPUB files"
              onChange={(e) => {
                const chosen = Array.from(e.target.files ?? []);
                add(chosen);
                setResult(null);
                e.target.value = "";
              }}
            />
          </label>
          {skipped.length ? (
            <p className="meta" role="status">
              Already listed: {skipped.join(", ")}
            </p>
          ) : null}
          {files.length ? (
            <ul aria-label="Files to add" className="chips">
              {files.map((file, i) => (
                <li key={fileKey(file)} className="chip">
                  {file.name}{" "}
                  <button
                    type="button"
                    className="small"
                    aria-label={`Remove ${file.name}`}
                    onClick={() => {
                      setFiles((current) => current.filter((_, j) => j !== i));
                      setSkipped([]);
                    }}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        {result ? (
          <p role="status">
            {result}
            {toReference ? (
              <>
                {" "}
                {/* Opens the shelf with the dialog closed (#276). */}
                <a
                  href="/?shelf=reference"
                  onClick={(e) => {
                    // A modified or middle click opens the shelf elsewhere: this dialog stays.
                    if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey)
                      close.current();
                  }}
                >
                  Open Reference
                </a>
              </>
            ) : null}
          </p>
        ) : null}
        <div className="page-actions">
          <button ref={saveButton} type="submit" className="primary" disabled={busy || count === 0}>
            {busy ? "Saving…" : count > 1 ? `Save ${count}` : "Save"}
          </button>
          <span className="meta">
            Saved items land on Reading, or Reference for repos and tools.
          </span>
        </div>
      </form>
    </div>
  );
}

/**
 * The files to add with `added` after them, each listed once however often chosen (#276), and
 * the names of those left out as already listed. Also a file listed twice in one choice or drop
 * is kept once.
 */
function withNew(current: File[], added: File[]): { files: File[]; skipped: string[] } {
  const known = new Set(current.map(fileKey));
  const skipped: string[] = [];
  const fresh = added.filter((f) => {
    const key = fileKey(f);
    if (known.has(key)) {
      skipped.push(f.name);
      return false;
    }
    known.add(key);
    return true;
  });
  return { files: [...current, ...fresh], skipped };
}

/** A file as the list of files to add tells it apart. */
function fileKey(file: File): string {
  return `${file.name}:${file.size}:${file.lastModified}`;
}
