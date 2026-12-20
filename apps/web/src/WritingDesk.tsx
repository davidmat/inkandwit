/**
 * The Writing desk (docs/product-spec.md, "The Publicist"): the Publicist's pitches, checked by
 * the Librarian, and the owner's drafts. A starter draft is written only when the owner asks.
 * Drafts leave by copy or the share sheet; marking one published records the owner's link and sends nothing.
 */

import {
  type Draft,
  type DraftCitation,
  exportDraft,
  FORMAT_LABEL,
  formatProblem,
  type Pitch,
  type PitchFormat,
  type ResolvedSource,
} from "@library/schema";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import type { Api } from "./api";
import { Icon } from "./Icon";
import { Dialog, Empty, Failure, Loading, PageHeader } from "./Layout";
import { notify } from "./notify";
import { shareOut } from "./share";
import { usePageTitle } from "./title";

const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

const itemHref = (itemId: string) => `/items/${encodeURIComponent(itemId)}`;
const draftHref = (id: string) => `/desk/drafts/${encodeURIComponent(id)}`;

/** Runs an action and keeps its error for the page to show. */
function useAction(): [string | null, (action: () => Promise<unknown>) => Promise<void>] {
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (action: () => Promise<unknown>) => {
    try {
      setError(null);
      await action();
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  return [error, run];
}

function SourceLine({ source }: { source: ResolvedSource }) {
  return (
    <li>
      {source.quote ? <q>{source.quote}</q> : null}
      {source.note ? (
        <>
          {source.quote ? " " : null}
          <em>Your note: {source.note}</em>
        </>
      ) : null}{" "}
      <small>
        in <a href={itemHref(source.itemId)}>{source.title}</a>
      </small>
    </li>
  );
}

function PitchCard({ pitch, api, onChange }: { pitch: Pitch; api: Api; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, run] = useAction();
  async function draft() {
    setBusy(true);
    await run(async () => {
      const written = await api.requestDraft(pitch.id);
      window.location.assign(draftHref(written.id));
    });
    setBusy(false);
  }
  return (
    <article aria-label={`Pitch: ${pitch.topic}`} className="card pitch">
      <div className="card-head">
        <span className="card-kind">
          {FORMAT_LABEL[pitch.format]} · {pitch.topic}
        </span>
        <small className="card-time">
          {DATE.format(pitch.createdAt)}
          {pitch.state === "published" ? " · published" : null}
        </small>
      </div>
      <h3 className="pitch-angle">{pitch.angle}</h3>
      <p className="prose">
        <strong>Why now:</strong> {pitch.whyNow}
      </p>
      <details>
        <summary>Claims, checked by the Librarian</summary>
        <ol>
          {pitch.claims.map((claim) => (
            <li key={claim.text}>
              {claim.text}
              <ul>
                {claim.sources.map((s) => (
                  <SourceLine key={`${s.type}:${s.id}`} source={s} />
                ))}
              </ul>
            </li>
          ))}
        </ol>
      </details>
      <section aria-label="Supporting highlights and notes" className="pitch-support">
        <strong>From your reading</strong>
        <ul>
          {pitch.support.map((s) => (
            <SourceLine key={`${s.type}:${s.id}`} source={s} />
          ))}
        </ul>
      </section>
      {pitch.draftId ? (
        <a href={draftHref(pitch.draftId)}>Open the draft</a>
      ) : (
        <div className="row-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => void draft()}>
            {busy ? "Writing a starter draft…" : "Write a starter draft"}
          </button>
          <span className="grow" />
          <button
            type="button"
            className="quiet-action"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await api.dismissPitch(pitch.id);
                onChange();
              })
            }
          >
            Not interested
          </button>
        </div>
      )}
      {error ? <p role="alert">{error}</p> : null}
    </article>
  );
}

function NewDraft({ api }: { api: Api }) {
  const [title, setTitle] = useState("");
  const [format, setFormat] = useState<PitchFormat>("linkedin");
  const [error, run] = useAction();
  async function create(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    await run(async () => {
      const draft = await api.createDraft({ format, title: title.trim(), body: "" });
      window.location.assign(draftHref(draft.id));
    });
  }
  return (
    <form onSubmit={create} aria-label="New draft" className="stack-form">
      <input
        aria-label="Title"
        placeholder="Title of a new draft"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <FormatSelect value={format} onChange={setFormat} />
      <div className="page-actions">
        <button type="submit" className="primary" disabled={!title.trim()}>
          Start the draft
        </button>
      </div>
      {error ? <p role="alert">{error}</p> : null}
    </form>
  );
}

function FormatSelect({
  value,
  onChange,
}: {
  value: PitchFormat;
  onChange: (format: PitchFormat) => void;
}) {
  return (
    <select
      aria-label="Format"
      value={value}
      onChange={(e) => onChange(e.target.value as PitchFormat)}
    >
      {(Object.keys(FORMAT_LABEL) as PitchFormat[]).map((f) => (
        <option key={f} value={f}>
          {FORMAT_LABEL[f]}
        </option>
      ))}
    </select>
  );
}

/** Pitches and drafts. */
export function WritingDeskPage({ api }: { api: Api }) {
  const [pitches, setPitches] = useState<Pitch[] | null>(null);
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [error, run] = useAction();
  const [starting, setStarting] = useState(false);
  const load = useCallback(
    () =>
      run(async () => {
        const [p, d] = await Promise.all([api.pitches(), api.drafts()]);
        setPitches(p.pitches);
        setDrafts(d.drafts);
      }),
    [api, run],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const open = pitches?.filter((p) => p.state === "ready") ?? [];
  return (
    <div className="desk">
      <PageHeader title="Writing desk">
        <button type="button" className="primary" onClick={() => setStarting(true)}>
          New draft…
        </button>
      </PageHeader>
      {starting ? (
        <Dialog title="New draft" onClose={() => setStarting(false)}>
          <NewDraft api={api} />
        </Dialog>
      ) : null}
      {pitches === null ? (
        error ? (
          <Failure message={error} onRetry={() => void load()} />
        ) : (
          <Loading rows={4} />
        )
      ) : (
        <div className="split">
          <section aria-label="Pitches" className="split-main">
            <h2>Pitches</h2>
            {error ? <p role="alert">{error}</p> : null}
            {open.length === 0 ? (
              <Empty>
                No pitches right now. The Publicist pitches from what you have been reading and
                highlighting; nothing is ever posted for you.
              </Empty>
            ) : null}
            <div className="cards pitch-list">
              {open.map((pitch) => (
                <PitchCard key={pitch.id} pitch={pitch} api={api} onChange={() => void load()} />
              ))}
            </div>
          </section>
          <section aria-label="Drafts" className="split-side">
            <h2>Drafts</h2>
            {drafts?.length === 0 ? <p className="muted">No drafts yet.</p> : null}
            <ul className="cards compact">
              {drafts?.map((d) => (
                <li key={d.id} className="item-row">
                  <a className="item-title" href={draftHref(d.id)}>
                    {d.title}
                  </a>
                  <small className="meta">
                    {FORMAT_LABEL[d.format]} · {d.publishedAt ? "published" : "draft"}
                  </small>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}

function CitationLine({ citation }: { citation: DraftCitation }) {
  return (
    <li>
      <code>
        [{citation.type}:{citation.id.slice(0, 8)}]
      </code>{" "}
      {citation.owner ? "Your note" : "Source"}:{" "}
      {citation.quote && !citation.owner ? <q>{citation.quote}</q> : null}
      {citation.owner && citation.note ? <em>{citation.note}</em> : null}{" "}
      {citation.itemId ? (
        <small>
          in <a href={itemHref(citation.itemId)}>{citation.title}</a>
        </small>
      ) : null}
      {!citation.publishable ? (
        <strong role="alert">
          {" "}
          {citation.itemId
            ? 'Marked "not for publication" or "do not process": remove it.'
            : "Not in the library."}
        </strong>
      ) : null}
    </li>
  );
}

/** One draft: edit, copy out, mark published. */
export function DraftPage({ api, draftId }: { api: Api; draftId: string }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  usePageTitle(draft?.title);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [format, setFormat] = useState<PitchFormat>("linkedin");
  const [url, setUrl] = useState("");
  const [error, run] = useAction();
  // What was done is said in the one place for notices (decision 827): the page may be long, and
  // a line under its last paragraph was out of sight from the bar that was pressed.
  const say = (text: string) => notify({ name: "draft", text });
  const show = useCallback((d: Draft) => {
    setDraft(d);
    setTitle(d.title);
    setBody(d.body);
    setFormat(d.format);
    setUrl(d.publishedUrl ?? "");
  }, []);
  useEffect(() => {
    void run(async () => show(await api.draft(draftId)));
  }, [api, draftId, run, show]);

  if (!draft)
    return (
      <div>
        {error ? (
          <Failure
            message={error}
            onRetry={() => void run(async () => show(await api.draft(draftId)))}
          />
        ) : (
          <Loading rows={6} label="Loading the draft…" />
        )}
      </div>
    );
  const changed = title !== draft.title || body !== draft.body || format !== draft.format;
  const blocked = draft.citations.filter((c) => !c.publishable);
  const problem = formatProblem(format, body);
  async function save(event?: FormEvent) {
    event?.preventDefault();
    await run(async () => {
      show(await api.updateDraft(draftId, { title, body, format }));
      say("Saved.");
    });
  }
  async function copy() {
    await run(async () => {
      if (!draft) return;
      const current = changed ? await api.updateDraft(draftId, { title, body, format }) : draft;
      show(current);
      await navigator.clipboard.writeText(exportDraft(current));
      say("Copied. Paste it where you publish.");
    });
  }
  /** The share sheet with the draft's text where the browser has one; else copied. */
  async function share() {
    if (!draft) return;
    // The share sheet opens straight from the press, with what the editor shows: the browser
    // allows it only while the press is recent, so the save of a changed draft comes after.
    const current = { ...draft, title, body, format };
    await run(async () => {
      const done = await shareOut({ title: current.title, text: exportDraft(current) });
      if (changed) show(await api.updateDraft(draftId, { title, body, format }));
      if (done === "copied") say("Copied. Paste it where you publish.");
      if (done === "shared") say("Shared.");
    });
  }
  /** Marks it published (or not), saving the editor's changes first so they are not lost (#274). */
  async function markPublished(at: string | null) {
    if (changed) await api.updateDraft(draftId, { title, body, format });
    show(await api.publishDraft(draftId, at));
  }
  async function publish(event: FormEvent) {
    event.preventDefault();
    await run(async () => {
      await markPublished(url.trim());
      say("Marked published. The Publicist will not pitch this topic again.");
    });
  }
  return (
    <div className="reader-page">
      <nav className="reader-bar" aria-label="Draft">
        <a className="icon-button" href="/desk" aria-label="Back to the Writing desk">
          <Icon name="back" size={18} />
        </a>
        <span className="grow" />
        <a className="button small rail-link" href="#draft-rail">
          Sources
        </a>
      </nav>
      <div className="reader-layout">
        <form onSubmit={save} className="reader-main draft-form">
          <input
            aria-label="Title"
            className="title-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <FormatSelect value={format} onChange={setFormat} />
          <textarea
            aria-label="Draft"
            className="draft-body"
            rows={18}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <small>
            {format === "x" ? "Separate posts with a line holding only ---. " : null}
            Citation marks such as [highlight:…] link each claim to its source; they are left out
            when you copy.
          </small>
          <p className="draft-counter muted" aria-live="polite">
            {body.length} characters
          </p>
          {problem ? <p role="status">{problem}</p> : null}
          <div className="row-actions">
            <button type="submit" disabled={!changed}>
              Save
            </button>
            <button type="button" onClick={() => void copy()} disabled={blocked.length > 0}>
              Copy
            </button>
            <button type="button" onClick={() => void share()} disabled={blocked.length > 0}>
              Share
            </button>
          </div>
        </form>
        <aside className="reader-rail" id="draft-rail" aria-label="About this draft">
          <section aria-label="Sources" className="rail-section">
            <h2 className="rail-heading">Sources</h2>
            {draft.citations.length === 0 ? <p>No citations.</p> : null}
            <ul className="citations">
              {draft.citations.map((c) => (
                <CitationLine key={`${c.type}:${c.id}`} citation={c} />
              ))}
            </ul>
          </section>
          <section aria-label="Publishing" className="rail-section">
            <h2 className="rail-heading">Published</h2>
            {draft.publishedAt ? (
              <p>
                Published {DATE.format(draft.publishedAt)}
                {draft.publishedUrl ? (
                  <>
                    {" "}
                    at <a href={draft.publishedUrl}>{draft.publishedUrl}</a>
                  </>
                ) : null}
                .{" "}
                <button type="button" onClick={() => void run(() => markPublished(null))}>
                  Not published
                </button>
              </p>
            ) : (
              <form onSubmit={publish} className="stack-form">
                <label>
                  Link to where you published it
                  <input type="url" required value={url} onChange={(e) => setUrl(e.target.value)} />
                </label>
                <button type="submit" disabled={!url.trim() || blocked.length > 0}>
                  Mark published
                </button>
              </form>
            )}
          </section>
        </aside>
      </div>
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
