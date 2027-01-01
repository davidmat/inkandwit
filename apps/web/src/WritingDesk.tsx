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
  withoutMarks,
} from "@library/schema";
import {
  type FormEvent,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Account } from "./account";
import { type Api, ApiError } from "./api";
import { useAutosave } from "./autosave";
import { citationKeys, numberable, withMarks, withNumbers } from "./citations";
import {
  draftHref,
  forgetWords,
  isSent,
  type KeptDraft,
  keep,
  openDraft,
  pageOpen,
  sayApart,
  sendWords,
  type Words,
} from "./draft-words";
import { useGrowingField } from "./growing-field";
import { Icon } from "./Icon";
import { Dialog, Empty, Failure, Loading, Menu, PageHeader } from "./Layout";
import { closeNotice, notify } from "./notify";
import { shareOut } from "./share";
import { isBeingWritten, requestStarter, waitFor } from "./starter-drafts";
import { usePageTitle } from "./title";
import { Time } from "./when";

const itemHref = (itemId: string) => `/items/${encodeURIComponent(itemId)}`;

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

/**
 * What a pitch or one of its claims rests on, an item at a time (#389): the item is named once,
 * with its passages and the owner's notes under its name. A highlight and the note on it carry
 * the same words, so a line is printed once.
 */
function Sources({ sources }: { sources: ResolvedSource[] }) {
  const items = new Map<string, ResolvedSource[]>();
  for (const source of sources)
    items.set(source.itemId, [...(items.get(source.itemId) ?? []), source]);
  return (
    <ul className="citations pitch-sources">
      {[...items.entries()].map(([itemId, group]) => {
        const said = new Map<string, ResolvedSource>();
        for (const source of group) {
          const words = `${source.quote ?? ""}\n${source.note ?? ""}`;
          if (words.trim() && !said.has(words)) said.set(words, source);
        }
        return (
          <li key={itemId}>
            <a href={itemHref(itemId)}>{group[0]?.title}</a>
            {[...said.entries()].map(([words, source]) => (
              <p key={words}>
                {source.quote ? <q>{source.quote}</q> : null}
                {source.quote && source.note ? " " : null}
                {source.note ? <em>Your note: {source.note}</em> : null}
              </p>
            ))}
          </li>
        );
      })}
    </ul>
  );
}

/** Opens an address of the app. Without the router (a page drawn by itself) it is loaded. */
type Go = (href: string) => void;
const load: Go = (href) => window.location.assign(href);

function PitchCard({
  pitch,
  api,
  go,
  onChange,
}: {
  pitch: Pitch;
  api: Api;
  go: Go;
  onChange: () => void;
}) {
  // Its draft may have been asked for before the Desk was left and opened again (#935).
  const [writing, setWriting] = useState(() => isBeingWritten(pitch.id));
  const [dismissing, setDismissing] = useState(false);
  const busy = writing || dismissing;
  const [error, setError] = useState<string | null>(null);
  const opens = useRef(go);
  opens.current = go;
  const [here] = useState(() => ({
    arrived: (draft: Draft) => opens.current(draftHref(draft.id)),
    failed: (reason: string) => {
      setError(reason);
      setWriting(false);
    },
  }));
  useEffect(() => waitFor(pitch.id, here), [pitch.id, here]);
  function draft() {
    setError(null);
    setWriting(true);
    requestStarter(api, pitch.id, here);
  }
  async function dismiss() {
    setError(null);
    setDismissing(true);
    try {
      await api.dismissPitch(pitch.id);
      onChange();
    } catch (e) {
      setError((e as Error).message);
      setDismissing(false);
    }
  }
  return (
    <article aria-label={`Pitch: ${pitch.topic}`} className="card pitch">
      <div className="card-head">
        <span className="card-kind">{FORMAT_LABEL[pitch.format]}</span>
        <small className="card-time">
          <Time at={pitch.createdAt} />
          {pitch.state === "published" ? " · published" : null}
        </small>
      </div>
      {/* The heading is the pitch's few words; its angle, a sentence or two, is read (#389). */}
      <h3 className="pitch-topic">{pitch.topic}</h3>
      <p className="prose pitch-angle">{pitch.angle}</p>
      <p className="prose">
        <strong>Why now:</strong> {pitch.whyNow}
      </p>
      <details>
        <summary>Claims, checked by the Librarian</summary>
        <ol>
          {pitch.claims.map((claim) => (
            <li key={claim.text}>
              {claim.text}
              <Sources sources={claim.sources} />
            </li>
          ))}
        </ol>
      </details>
      <section aria-label="Supporting highlights and notes" className="pitch-support">
        <strong>From your reading</strong>
        <Sources sources={pitch.support} />
      </section>
      {pitch.draftId ? (
        <a href={draftHref(pitch.draftId)}>Open the draft</a>
      ) : (
        <div className="row-actions">
          <button type="button" className="primary" disabled={busy} onClick={draft}>
            {writing ? "Writing a starter draft…" : "Write a starter draft"}
          </button>
          <span className="grow" />
          <button
            type="button"
            className="quiet-action"
            disabled={busy}
            onClick={() => void dismiss()}
          >
            Not interested
          </button>
        </div>
      )}
      {error ? <p role="alert">{error}</p> : null}
    </article>
  );
}

function NewDraft({ api, go }: { api: Api; go: Go }) {
  const [title, setTitle] = useState("");
  const [format, setFormat] = useState<PitchFormat>("linkedin");
  const [error, run] = useAction();
  const [busy, setBusy] = useState(false);
  const making = useRef(false);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  async function create(event: FormEvent) {
    event.preventDefault();
    if (!title.trim() || making.current) return;
    making.current = true;
    setBusy(true);
    await run(async () => {
      const draft = await api.createDraft({ format, title: title.trim(), body: "" });
      // The dialog was closed or the Desk left meanwhile: nobody is moved (#935).
      if (shown.current) go(draftHref(draft.id));
      else
        notify({
          name: `draft-made-${draft.id}`,
          text: "Your new draft is on the Writing desk.",
          link: { label: "Open it", href: draftHref(draft.id) },
        });
    });
    making.current = false;
    setBusy(false);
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
        <button type="submit" className="primary" disabled={busy || !title.trim()}>
          Start the draft
        </button>
      </div>
      {error ? <p role="alert">{error}</p> : null}
    </form>
  );
}

/**
 * A draft's title, written in place. It wraps and grows with its words (decision 908): as one
 * line of input a title longer than the column was cut mid-word, and could not be read whole
 * while it was written. It is still one line of words: Enter saves, and a pasted line break is a
 * space.
 */
function TitleField({ value, onChange }: { value: string; onChange: (title: string) => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  useGrowingField(field, value);
  return (
    <textarea
      ref={field}
      aria-label="Title"
      className="title-input"
      rows={1}
      value={value}
      maxLength={300}
      onChange={(e) => onChange(e.target.value.replace(/\s*\n\s*/g, " "))}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.currentTarget.form?.requestSubmit();
      }}
    />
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
export function WritingDeskPage({ api, go = load }: { api: Api; go?: Go }) {
  const [pitches, setPitches] = useState<Pitch[] | null>(null);
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [error, run] = useAction();
  const [starting, setStarting] = useState(false);
  const read = useCallback(
    () =>
      run(async () => {
        const [p, d] = await Promise.all([api.pitches(), api.drafts()]);
        setPitches(p.pitches);
        setDrafts(d.drafts);
      }),
    [api, run],
  );
  useEffect(() => {
    void read();
  }, [read]);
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
          <NewDraft api={api} go={go} />
        </Dialog>
      ) : null}
      {pitches === null ? (
        error ? (
          <Failure message={error} onRetry={() => void read()} />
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
                <PitchCard
                  key={pitch.id}
                  pitch={pitch}
                  api={api}
                  go={go}
                  onChange={() => void read()}
                />
              ))}
            </div>
          </section>
          <section aria-label="Drafts" className="split-side">
            <h2>Drafts</h2>
            {drafts?.length === 0 ? (
              <Empty>No drafts yet. Start one from a pitch, or with New draft.</Empty>
            ) : null}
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

/**
 * A source of a draft under the number its marks carry in the text (#389): the item, then the
 * passage, or the owner's note. Drawn as an Encyclopedia page draws its sources (decision 822).
 */
function CitationLine({
  citation,
  n,
  mark,
}: {
  citation: DraftCitation;
  n: number;
  /** The text shows this source's mark as it is stored, so the list names it that way too. */
  mark: boolean;
}) {
  return (
    <li>
      <span className="source-numbers">
        <span className="visually-hidden">Source </span>
        {n}
      </span>
      <div>
        <div className="source-head">
          <p className="source-title">
            {citation.itemId ? (
              <a href={itemHref(citation.itemId)}>{citation.title}</a>
            ) : (
              <span>{citation.title}</span>
            )}
          </p>
        </div>
        {mark ? (
          <code>
            [{citation.type}:{citation.id}]
          </code>
        ) : null}
        {citation.owner && citation.note ? <em>Your note: {citation.note}</em> : null}
        {!citation.owner && citation.quote ? <q>{citation.quote}</q> : null}
        {!citation.publishable ? (
          <strong role="alert">
            {citation.itemId
              ? 'Marked "not for publication" or "do not process": remove it.'
              : "Remove its mark from the text."}
          </strong>
        ) : null}
      </div>
    </li>
  );
}

/**
 * One draft: edit, copy out, mark published. When its words became a draft of their own
 * (`draft-words.ts`), the page stays as it is and only its address moves (`onMoved`); any other new
 * address is another draft, drawn afresh.
 */
export function DraftPage({
  api,
  draftId,
  onMoved,
  go = load,
}: {
  api: Api;
  draftId: string;
  onMoved?: (draftId: string) => void;
  go?: Go;
}) {
  const shown = useRef({ id: draftId, nth: 0 });
  if (shown.current.id !== draftId) shown.current = { id: draftId, nth: shown.current.nth + 1 };
  return (
    <DraftEditor
      key={shown.current.nth}
      api={api}
      draftId={draftId}
      go={go}
      onMoved={(id) => {
        if (!onMoved) return;
        shown.current.id = id;
        onMoved(id);
      }}
    />
  );
}

/** What is said when a save did not work: where the words are meanwhile. */
function notSaved(reason: string, stored: boolean): string {
  if (!stored) return `This draft is not saved: ${reason} Keep this page open until it is.`;
  return navigator.onLine === false
    ? "You are offline. What you write is kept on this device and saved when the network is back."
    : `This draft is not saved: ${reason} What you wrote is kept on this device.`;
}

function DraftEditor({
  api,
  draftId,
  onMoved,
  go,
}: {
  api: Api;
  draftId: string;
  onMoved: (draftId: string) => void;
  go: Go;
}) {
  const user = useContext(Account)?.id ?? "";
  // The draft as the Library last answered it. Its words are not put back in the fields: they are
  // older than what is being typed (#934).
  const [draft, setDraft] = useState<Draft | null>(null);
  usePageTitle(draft?.title);
  const [words, setWords] = useState<Words>({ title: "", body: "", format: "linkedin" });
  const [url, setUrl] = useState("");
  // The editor shows a mark as its source's number, `[source 2]`, and `words.body` stays the text
  // as it is stored (`citations.ts`). A number stays its source's for as long as the page is open,
  // also while the source is out of the text: the page saves itself between a cut and its paste,
  // and a number that moved meanwhile would come back as another source.
  const [numbers, setNumbers] = useState<{ keys: string[]; on: boolean }>({ keys: [], on: true });
  const { keys } = numbers;
  const numbered = numbers.on;
  // What was done is said in the one place for notices (decision 827): the page may be long, and
  // a line under its last paragraph was out of sight from the bar that was pressed. What could
  // not be done is said there too, in the same notice's place, and stays until it is closed or
  // the next try works (decision 907). Only a draft that could not be loaded is said in the page.
  const say = (text: string) => notify({ name: "draft", text });
  const run = useCallback(async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (e) {
      notify({ name: "draft", text: (e as Error).message, stays: true });
    }
  }, []);
  const [error, setError] = useState<string | null>(null);

  // The words of this page until the Library has them, and whether the browser keeps them too.
  const [page] = useState(() => crypto.randomUUID());
  const kept = useRef<KeptDraft | null>(null);
  const stored = useRef(true);
  const mounted = useRef(false);
  const moved = useRef(onMoved);
  moved.current = onMoved;

  const editor = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<number | null>(null);
  useGrowingField(editor, numbered ? withNumbers(words.body, keys) : words.body);
  /** Every source this page was told of: one cut out and pasted back is known before its save. */
  const sourcesSeen = useRef(new Map<string, DraftCitation>());
  /** Delete draft was chosen: asked, on its way, or refused with the reason. */
  const [deleting, setDeleting] = useState<{ busy: boolean; refused: string | null } | null>(null);

  /** Takes the Library's answer to a save: its sources and its dates, never its words. */
  const answered = useCallback((d: Draft) => {
    for (const c of d.citations) sourcesSeen.current.set(`${c.type}:${c.id}`, c);
    if (!mounted.current) return;
    setDraft(d);
    setNumbers((now) => {
      const more = citationKeys(d.citations).filter((key) => !now.keys.includes(key));
      if (more.length === 0) return now;
      const body = kept.current?.words.body ?? d.body;
      const next = [...now.keys, ...more];
      const on = now.on && numberable(body, next);
      // A mark typed as it is stored becomes a number, which is shorter: the caret stays behind
      // the same words.
      const field = editor.current;
      if (now.on && field && field === document.activeElement) {
        const before = withMarks(field.value.slice(0, field.selectionStart), now.keys);
        caret.current = (on ? withNumbers(before, next) : before).length;
      }
      return { keys: next, on };
    });
  }, []);

  const save = useAutosave<"words">(async () => {
    const mine = kept.current;
    if (!mine) return;
    const sent = await sendWords(api, mine);
    if (sent.draft) answered(sent.draft);
    if (sent.draft && sent.apart) {
      sayApart(sent.draft, sent.apart, mounted.current);
      if (mounted.current) moved.current(sent.draft.id);
    }
  });
  const { changed, finish } = save;

  function write(change: Partial<Words>, pace: "now" | "typing") {
    const mine = kept.current;
    if (!mine) return;
    mine.words = { ...mine.words, ...change };
    mine.at = Date.now();
    stored.current = keep(mine);
    setWords(mine.words);
    changed("words", pace);
  }

  const load = useCallback(async () => {
    setError(null);
    try {
      const found = await openDraft(api, draftId, page, user);
      if (!mounted.current || kept.current) return;
      kept.current = found.kept;
      const keys = citationKeys(found.draft.citations);
      for (const c of found.draft.citations) sourcesSeen.current.set(`${c.type}:${c.id}`, c);
      setNumbers({ keys, on: numberable(found.kept.words.body, keys) });
      setWords(found.kept.words);
      setUrl(found.draft.publishedUrl ?? "");
      setDraft(found.draft);
      if (!isSent(found.kept)) changed("words", "now");
    } catch (e) {
      if (mounted.current) setError((e as Error).message);
    }
  }, [api, draftId, page, user, changed]);
  // An address this page moved to itself is not another draft to read.
  const first = useRef(load);
  useEffect(() => {
    mounted.current = true;
    const close = pageOpen(page, finish);
    void first.current();
    return () => {
      mounted.current = false;
      const mine = kept.current;
      if (!mine || isSent(mine)) return close();
      // The last words are on their way; the page is this draft's until they are answered.
      void finish()
        .catch((e: Error) =>
          notify({
            name: "draft",
            text: notSaved(e.message, stored.current),
            stays: !stored.current,
            link: { label: "Open the draft", href: draftHref(mine.draftId) },
          }),
        )
        .finally(() => {
          if (!mounted.current) close();
        });
    };
  }, [page, finish]);

  // Only words the browser does not keep are lost with the page, so only then does it ask.
  useEffect(() => {
    const ask = (event: BeforeUnloadEvent) => {
      if (kept.current && !isSent(kept.current) && !stored.current) event.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, []);

  // A save that failed is said once, with a way to try again, until one worked.
  const failure = save.failures[0]?.message ?? null;
  const saved = save.mark?.state === "saved";
  const notice = useRef<number | null>(null);
  useEffect(() => {
    if (failure !== null)
      notice.current = notify({
        name: "draft",
        text: notSaved(failure, stored.current),
        stays: true,
        action: { label: "Try again", run: finish },
      });
    else if (saved && notice.current !== null) {
      closeNotice(notice.current);
      notice.current = null;
    }
  }, [failure, saved, finish]);

  // A number as it was typed and as the field writes it differ in their space, which does not
  // break a line. Where the field's text is not what was typed, the caret is put back where the
  // owner left it: a field given new text moves it to the end.
  useLayoutEffect(() => {
    if (caret.current === null) return;
    editor.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  });

  if (!draft)
    return (
      <div>
        {error ? (
          <Failure message={error} onRetry={() => void load()} />
        ) : (
          <Loading rows={6} label="Loading the draft…" />
        )}
      </div>
    );
  const { title, body, format } = words;
  const blocked = draft.citations.filter((c) => !c.publishable);
  const problem = formatProblem(format, body);
  /** The draft as the editor shows it, for taking it out before its save is answered. */
  const asShown = { ...words, citations: [...sourcesSeen.current.values()] };
  /**
   * The clipboard is written within the press, with what the editor shows: Safari allows it only
   * then (#938). The save of a changed draft comes after.
   */
  async function copy() {
    await run(async () => {
      await navigator.clipboard.writeText(exportDraft(asShown));
      say("Copied. Paste it where you publish.");
      await finish();
    });
  }
  /**
   * Deletes the draft, its last words with it: nothing typed here is sent any more, and a save
   * on its way ends first, or it would find no draft and make one of its own.
   */
  async function remove() {
    const mine = kept.current;
    if (!mine || deleting?.busy) return;
    setDeleting({ busy: true, refused: null });
    kept.current = null;
    await finish().catch(() => {});
    try {
      await api.deleteDraft(mine.draftId);
    } catch (e) {
      // Deleted already, on another device: that is what was asked.
      if (!(e instanceof ApiError && e.status === 404)) {
        kept.current = mine;
        if (!isSent(mine)) changed("words", "typing");
        if (mounted.current) setDeleting({ busy: false, refused: (e as Error).message });
        return;
      }
    }
    forgetWords(mine.page);
    notify({ name: "draft", text: "Draft deleted." });
    if (mounted.current) go("/desk");
  }
  /** The share sheet with the draft's text where the browser has one; else copied. */
  async function share() {
    // The share sheet opens straight from the press, with what the editor shows: the browser
    // allows it only while the press is recent, so the save of a changed draft comes after.
    await run(async () => {
      const done = await shareOut({ title: words.title, text: exportDraft(asShown) });
      await finish();
      if (done === "copied") say("Copied. Paste it where you publish.");
      if (done === "shared") say("Shared.");
    });
  }
  /** Marks it published (or not), saving the editor's changes first so they are not lost (#274). */
  async function markPublished(at: string | null) {
    await finish();
    const mine = kept.current as KeptDraft;
    const d = await api.publishDraft(mine.draftId, at);
    mine.basedOn = Math.max(mine.basedOn, d.updatedAt);
    answered(d);
    setUrl(d.publishedUrl ?? "");
  }
  async function publish(event: FormEvent) {
    event.preventDefault();
    await run(async () => {
      await markPublished(url.trim());
      say("Marked published. The Publicist will not pitch this topic again.");
    });
  }
  // In sight while writing, at the top of the page: what became of the words as they stand now.
  const waits = kept.current !== null && !isSent(kept.current);
  const mark = failure !== null ? "Not saved" : waits ? "Saving…" : saved ? "Saved" : null;
  const sources = draft.citations
    .map((citation) => ({ citation, n: keys.indexOf(`${citation.type}:${citation.id}`) + 1 }))
    .sort((a, b) => a.n - b.n);
  return (
    <div className="reader-page">
      <nav className="reader-bar" aria-label="Draft">
        <a className="icon-button" href="/desk" aria-label="Back to the Writing desk">
          <Icon name="back" size={18} />
        </a>
        <span className="grow" />
        {mark ? <small className="save-mark">{mark}</small> : null}
        <a className="button small rail-link" href="#draft-rail">
          Sources
        </a>
        <Menu label="More for this draft">
          <button
            type="button"
            className="danger"
            onClick={() => setDeleting({ busy: false, refused: null })}
          >
            Delete draft…
          </button>
        </Menu>
      </nav>
      {deleting ? (
        <Dialog title="Delete this draft?" onClose={() => deleting.busy || setDeleting(null)}>
          <p>
            “{title.trim() || draft.title}” is deleted for good, and nothing brings it back.
            {draft.pitchId ? " Its pitch is offered on the Writing desk again." : null}
          </p>
          <div className="page-actions">
            <button type="button" disabled={deleting.busy} onClick={() => setDeleting(null)}>
              Keep it
            </button>
            <button
              type="button"
              className="danger"
              disabled={deleting.busy}
              onClick={() => void remove()}
            >
              {deleting.busy ? "Deleting…" : "Delete draft"}
            </button>
          </div>
          {deleting.refused ? <p role="alert">{deleting.refused}</p> : null}
        </Dialog>
      ) : null}
      <div className="reader-layout">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save.leave();
          }}
          onBlur={save.leave}
          className="reader-main draft-form"
        >
          <TitleField value={title} onChange={(title) => write({ title }, "typing")} />
          {title.trim() ? null : (
            <p role="status">Without a title, the draft keeps the last one it had.</p>
          )}
          <FormatSelect value={format} onChange={(format) => write({ format }, "now")} />
          <textarea
            aria-label="Draft"
            className="draft-body"
            ref={editor}
            value={numbered ? withNumbers(body, keys) : body}
            onChange={(e) => {
              const typed = e.target.value;
              const stored = numbered ? withMarks(typed, keys) : typed;
              if (numbered && withNumbers(stored, keys) !== typed)
                caret.current = e.target.selectionStart;
              write({ body: stored }, "typing");
            }}
          />
          {format === "x" || draft.citations.length > 0 ? (
            <small>
              {format === "x" ? "Separate posts with a line holding only ---. " : null}
              {draft.citations.length === 0
                ? null
                : numbered
                  ? `A mark such as [source 1] ties a claim to that source in Sources. ${
                      format === "article"
                        ? "A copied article lists its sources at its end."
                        : "Marks are left out when you copy."
                    }`
                  : "Citation marks such as [highlight:…] link each claim to its source; they are left out when you copy."}
            </small>
          ) : null}
          {/* What is counted is what leaves: the marks are not part of a post's length. */}
          <p className="draft-counter muted">{withoutMarks(body).trim().length} characters</p>
          {problem ? <p role="status">{problem}</p> : null}
          <div className="row-actions">
            <button type="button" onClick={() => void copy()} disabled={blocked.length > 0}>
              Copy
            </button>
            <button type="button" onClick={() => void share()} disabled={blocked.length > 0}>
              Share
            </button>
          </div>
        </form>
        <aside className="reader-rail" id="draft-rail" aria-label="About this draft">
          <section aria-label="Sources" className="rail-section sources">
            <h2 className="rail-heading">Sources</h2>
            {draft.citations.length === 0 ? (
              <p className="muted">This draft cites nothing from your library.</p>
            ) : (
              <ul className="source-groups draft-sources">
                {sources.map(({ citation, n }) => (
                  <CitationLine
                    key={`${citation.type}:${citation.id}`}
                    citation={citation}
                    n={n}
                    mark={!numbered}
                  />
                ))}
              </ul>
            )}
          </section>
          <section aria-label="Publishing" className="rail-section">
            <h2 className="rail-heading">Published</h2>
            {draft.publishedAt ? (
              <p>
                Published <Time at={draft.publishedAt} />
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
    </div>
  );
}
