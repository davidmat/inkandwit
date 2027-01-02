/** The dialogs of Feeds' sources: one source's settings, ending a subscription, and an import. */
import { heard } from "@library/i18n";
import type { ImportedSource, Source, SourceContent } from "@library/schema";
import { type FormEvent, useState } from "react";
import { Status } from "./announce";
import { Dialog, Said } from "./Layout";

/** The name a source is listed under. */
export function sourceName(source: Source): string {
  return source.title ?? source.address;
}

export type SourceEdit = { source: Source; field: "title" | "folder" | "content" };

const CONTENT_SETTINGS: { value: SourceContent; label: string; help: string }[] = [
  {
    value: "auto",
    label: "Automatic",
    help: "Whole posts open as the feed sends them; openings and links open as their page.",
  },
  { value: "feed", label: "Feed", help: "Always what the feed sends." },
  { value: "page", label: "Full page", help: "Always the page, as Ink & Wit reads it." },
];

/** Rename, folder or content setting of one source. */
export function SourceDialog({
  source,
  field,
  folders,
  onClose,
  onSave,
}: {
  source: Source;
  field: SourceEdit["field"];
  folders: string[];
  onClose: () => void;
  onSave: (update: {
    title?: string | null;
    folder?: string | null;
    content?: SourceContent;
  }) => Promise<void>;
}) {
  const [title, setTitle] = useState(source.title === source.feedTitle ? "" : (source.title ?? ""));
  const [folder, setFolder] = useState(source.folder ?? "");
  const [content, setContent] = useState<SourceContent>(source.content);
  const [error, setError] = useState<string | null>(null);
  const name = sourceName(source);

  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      setError(null);
      if (field === "title") await onSave({ title: title.trim() || null });
      else if (field === "folder") await onSave({ folder: folder.trim() || null });
      else await onSave({ content });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const heading =
    field === "title" ? `Rename ${name}` : field === "folder" ? `Folder for ${name}` : name;
  return (
    <Dialog title={heading} onClose={onClose}>
      <form className="stack-form" onSubmit={submit} aria-label={heading}>
        {field === "title" ? (
          <label>
            Name
            <input
              type="text"
              maxLength={200}
              value={title}
              placeholder={source.feedTitle ?? source.address}
              onChange={(e) => setTitle(e.target.value)}
            />
            <small>Leave it empty to use the feed's own title.</small>
          </label>
        ) : field === "folder" ? (
          <label>
            Folder
            <input
              type="text"
              maxLength={100}
              list="periodicals-folders"
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
            />
            <datalist id="periodicals-folders">
              {folders.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
            <small>A source is in one folder at most. Leave it empty to take it out.</small>
          </label>
        ) : (
          <fieldset className="choice-list">
            <legend>Open entries as</legend>
            {CONTENT_SETTINGS.map((option) => (
              <label key={option.value}>
                <input
                  type="radio"
                  name="content"
                  value={option.value}
                  checked={content === option.value}
                  onChange={() => setContent(option.value)}
                />
                <span>
                  <strong>{option.label}</strong> <small>{option.help}</small>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        <Said message={error} />
        <div className="page-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** A folder's new name; every source in it moves, all at once (decision 1689). */
export function FolderDialog({
  folder,
  folders,
  onClose,
  onSave,
}: {
  folder: string;
  folders: string[];
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(folder);
  const [error, setError] = useState<string | null>(null);
  const to = name.replace(/\s+/g, " ").trim();
  const heading = `Rename ${folder}`;
  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      setError(null);
      if (to === folder) onClose();
      else await onSave(to);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <Dialog title={heading} onClose={onClose}>
      <form className="stack-form" onSubmit={submit} aria-label={heading}>
        <label>
          Name
          <input
            type="text"
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {to !== folder && folders.includes(to) ? (
            <small>There is a folder {to} already: the two become one.</small>
          ) : null}
        </label>
        <Said message={error} />
        <div className="page-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!to}>
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}

const OUTCOME: Record<ImportedSource["outcome"], string> = {
  added: "Added",
  subscribed: "Already subscribed",
  refused: "Not added",
};

/**
 * What an import did, per source in the file; until the answer is there (`sources` null), that it
 * is being done (decision 1683).
 */
export function ImportReport({
  sources,
  onClose,
}: {
  sources: ImportedSource[] | null;
  onClose: () => void;
}) {
  const added = sources?.filter((s) => s.outcome === "added").length;
  return (
    <Dialog title="Import" onClose={onClose}>
      <div className="stack-form">
        <Status>
          {sources === null
            ? "Importing… A long list takes some seconds."
            : `${added} of ${sources.length} ${sources.length === 1 ? "subscription" : "subscriptions"} added. New ones fill in after their first check.`}
        </Status>
        {sources ? (
          <>
            <ul className="import-report" aria-label="Imported subscriptions">
              {sources.map((s) => (
                <li key={s.address}>
                  <span className="grow">{s.title ?? s.address}</span>
                  <small className={s.outcome === "refused" ? "refused" : undefined}>
                    {OUTCOME[s.outcome]}
                    {s.reason ? `: ${heard(s.reason)}` : ""}
                  </small>
                </li>
              ))}
            </ul>
            <div className="page-actions">
              <button type="button" className="primary" onClick={onClose}>
                Done
              </button>
            </div>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

/** Asks before a subscription ends, and says what goes with it (decision 1682). */
export function UnsubscribeDialog({
  source,
  onClose,
  onUnsubscribe,
}: {
  source: Source;
  onClose: () => void;
  onUnsubscribe: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unread = source.unreadCount;
  async function leave() {
    setBusy(true);
    setError(null);
    try {
      await onUnsubscribe();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Dialog title={`Unsubscribe from ${sourceName(source)}?`} onClose={onClose}>
      <div className="stack-form">
        <p>
          Its entries leave Feeds
          {unread ? `, ${unread === 1 ? "one" : unread} of them unread` : ""}. What you saved from
          it stays in your library.
        </p>
        <Said message={error} />
        <div className="page-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="danger" disabled={busy} onClick={() => void leave()}>
            Unsubscribe
          </button>
        </div>
      </div>
    </Dialog>
  );
}
