import { heard } from "@library/i18n";
import { MAX_LINK_CHECKS } from "@library/schema";
import { type DragEvent, type FormEvent, useEffect, useRef, useState } from "react";
import { Status } from "./announce";
import type { Api } from "./api";
import {
  ACCEPTED_FILES,
  describe,
  dropped,
  firstChoice,
  keptLine,
  type LinkChoice,
  type LinkFacts,
  onlyItem,
  refusedFile,
  refusedLine,
  saveAll,
  stepLine,
  typedLinks,
} from "./capture";
import { Icon } from "./Icon";
import { isEscape } from "./keys";
import { useBackdropClose } from "./Layout";
import { giveBack, isTopLayer, useModalLayer } from "./layer";
import { NO_HOVER, useMedia } from "./use-media";

/**
 * The Add dialog (decision 209): paste one or more links, or drop or choose PDF, EPUB and text files.
 * It replaces the sidebar's save field and the Library's upload control. Before saving it asks the
 * API what each link is (decision 851) and says what Save will do with it: a feed is subscribed to,
 * a repo or tool goes to Reference, anything else to Reading; each choice can be changed.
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
  /** What is said of files that were chosen and cannot be sent (#885). */
  const [refused, setRefused] = useState("");
  const saveButton = useRef<HTMLButtonElement>(null);
  const saved = useRef(false);
  // What it was opened with, read once when it opens.
  const opened = useRef(initial);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  /** Where the one item that came of it is, new or kept before. */
  const [only, setOnly] = useState<string | null>(null);
  const [toReference, setToReference] = useState(false);
  const [toPeriodicals, setToPeriodicals] = useState(false);
  const [over, setOver] = useState(false);
  const touch = useMedia(NO_HOVER);
  const field = useRef<HTMLTextAreaElement>(null);
  const links = typedLinks(text);
  // What the API found of each link: the source it is or names, and the item it is already.
  // Missing while not yet known.
  const [found, setFound] = useState<ReadonlyMap<string, LinkFacts>>(new Map());
  // The owner's own choices, which win over what Add offers first.
  const [chosen, setChosen] = useState<ReadonlyMap<string, LinkChoice["what"]>>(new Map());
  // Links whose check failed (offline, refused): shown as pages, and asked again on Save.
  const guessed = useRef(new Set<string>());
  const choiceIn = (known: ReadonlyMap<string, LinkFacts>, link: string): LinkChoice => {
    const offered = firstChoice(link, known.get(link));
    const what = chosen.get(link);
    const { source, kept } = known.get(link) ?? {};
    if (!what || what === offered.what) return offered;
    if (what === "subscribe") return source ? { what, source } : offered;
    if (what === "kept") return kept ? { what, item: kept } : offered;
    return { what, own: true };
  };
  const choiceFor = (link: string) => choiceIn(found, link);
  const unchecked = links.filter((link) => !found.has(link)).slice(0, MAX_LINK_CHECKS);
  const uncheckedKey = unchecked.join("\n");
  // Links are checked a moment after typing stops, a list at a time; one that cannot be checked
  // (offline, an error) is a page, and Save works as it always did.
  useEffect(() => {
    if (!uncheckedKey) return;
    const urls = uncheckedKey.split("\n");
    let live = true;
    const timer = setTimeout(() => {
      Promise.resolve()
        .then(() => api.checkLinks(urls))
        .then(
          (answer) => answer.links.map((l): [string, LinkFacts] => [l.url, l]),
          () => {
            for (const url of urls) guessed.current.add(url);
            return urls.map((url): [string, LinkFacts] => [url, { source: null }]);
          },
        )
        .then((pairs) => {
          if (live) setFound((current) => new Map([...current, ...pairs]));
        });
    }, CHECK_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, uncheckedKey]);

  const form = useRef<HTMLFormElement>(null);

  // Focus starts in the links field, stays in the dialog while it is open (Tab wraps), and goes
  // back to whatever opened it on close (milestone 15).
  // onClose is read through a ref so that a new function from the parent does not re-run this.
  const close = useRef(onClose);
  close.current = onClose;
  // Read before the page goes out of reach, which takes the focus from what opened this.
  const [opener] = useState(() => document.activeElement);
  const backdropRef = useRef<HTMLDivElement>(null);
  useModalLayer(backdropRef);
  useEffect(() => {
    // A shared link is ready to save: Save has focus, so one press saves it.
    const start = opened.current;
    if (start.text && typedLinks(start.text).length) saveButton.current?.focus();
    else field.current?.focus();
    if (start.save && !saved.current) {
      saved.current = true;
      form.current?.requestSubmit();
    }
    const onKey = (e: KeyboardEvent) => {
      // A dialog over this one (the sign-in of an ended session) has the keys.
      if (!isTopLayer(backdropRef)) return;
      if (isEscape(e)) close.current();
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
      giveBack(opener);
    };
  }, [opener]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setOnly(null);
    setToReference(false);
    setToPeriodicals(false);
    // Save does not go ahead on a guess: links not checked yet, or whose check failed, are asked
    // now, so a feed saved at once is still subscribed to. If that fails too, they are pages.
    const known = new Map(found);
    const ask = links.filter((link) => !known.has(link) || guessed.current.has(link));
    // In lists of as many as the API takes, side by side, until every link has its answer.
    const lists: string[][] = [];
    for (let i = 0; i < ask.length; i += MAX_LINK_CHECKS)
      lists.push(ask.slice(i, i + MAX_LINK_CHECKS));
    const answers = await Promise.all(
      lists.map((list) =>
        Promise.resolve()
          .then(() => api.checkLinks(list))
          .catch(() => null),
      ),
    );
    for (const answer of answers)
      for (const l of answer?.links ?? []) {
        known.set(l.url, l);
        guessed.current.delete(l.url);
      }
    if (answers.some(Boolean)) setFound(known);
    const outcome = await saveAll(
      api,
      links,
      files,
      undefined,
      new Map(links.map((link) => [link, choiceIn(known, link)])),
      (...step) => setResult(stepLine(...step)),
    );
    setBusy(false);
    setResult(describe(outcome));
    setOnly(onlyItem(outcome));
    // What was sent is not what it was: asked again, it is in the library by now.
    setFound(new Map([...known].filter(([link]) => !links.includes(link))));
    setToReference(outcome.reference > 0);
    setToPeriodicals(outcome.subscribed.length > 0);
    if (!outcome.failed.length) {
      setText("");
      setFiles([]);
      setSkipped([]);
      setRefused("");
      setChosen(new Map());
      // Save goes quiet with the links gone, and the keyboard with it: the next one goes in here.
      // On a phone that would put its keyboard over what the save came to.
      if (!touch) field.current?.focus();
    }
  }

  // A file that looks like one already listed is not added twice, and the owner is told (#276).
  // One that cannot be sent is named at once, and not listed (#885).
  function add(chosen: File[]) {
    const named = (why: "kind" | "size") =>
      chosen.filter((file) => refusedFile(file) === why).map((file) => file.name);
    setRefused(refusedLine(named("kind"), named("size")));
    const next = withNew(
      files,
      chosen.filter((file) => refusedFile(file) === null),
    );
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

  const count = links.filter((link) => choiceFor(link).what !== "kept").length + files.length;
  // A click on the dimmed page closes the dialog (decision 830), unless that would lose something:
  // links that were typed, files that were chosen, a save under way. Escape and Close still do.
  const backdrop = useBackdropClose(() => {
    if (!busy && !text.trim() && files.length === 0) onClose();
  });
  return (
    // The dimmed page: Escape and Close are the keyboard's way.
    <div ref={backdropRef} className="dialog-backdrop" {...backdrop}>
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
        {links.length ? (
          <ul className="link-plan" aria-label="What Save does with each link">
            {links.map((link) => (
              <LinkPlan
                key={link}
                link={link}
                facts={found.get(link)}
                close={close}
                failed={guessed.current.has(link)}
                choice={choiceFor(link)}
                onChoose={(what) => {
                  setChosen((current) => new Map(current).set(link, what));
                  setResult(null);
                }}
              />
            ))}
          </ul>
        ) : text.trim() ? (
          <Status className="meta">No link found. An address looks like example.com/page.</Status>
        ) : null}
        {/* Nothing is dropped on a phone: there the files are one button, with no frame to
            drop them in (decision 911). */}
        <div className="drop-area" data-over={over ? "true" : undefined}>
          {touch ? null : (
            <>
              <span>Drop PDF, EPUB or text files here, or</span>{" "}
            </>
          )}
          <label className="upload">
            <span>{touch ? "Choose PDF, EPUB or text files" : "choose files"}</span>
            <input
              type="file"
              accept={ACCEPTED_FILES}
              multiple
              aria-label="Choose PDF, EPUB or text files"
              onChange={(e) => {
                const chosen = Array.from(e.target.files ?? []);
                add(chosen);
                setResult(null);
                e.target.value = "";
              }}
            />
          </label>
          {skipped.length ? (
            <Status className="meta">Already listed: {skipped.join(", ")}</Status>
          ) : null}
          {refused ? <Status className="meta">{refused}</Status> : null}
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
          <Status>
            {result}
            {only ? <PlaceLink href={only} label="Open it" close={close} /> : null}
            {toReference ? (
              <PlaceLink href="/reference" label="Open Reference" close={close} />
            ) : null}
            {toPeriodicals ? (
              <PlaceLink href="/periodicals" label="Open Feeds" close={close} />
            ) : null}
          </Status>
        ) : null}
        <div className="page-actions">
          <button ref={saveButton} type="submit" className="primary" disabled={busy || count === 0}>
            {busy ? "Saving…" : count > 1 ? `Save ${count}` : "Save"}
          </button>
          <span className="meta">
            Links go to Reading, repos and tools to Reference, and feeds to Feeds.
          </span>
        </div>
      </form>
    </div>
  );
}

/** A link to where the saves went, which closes the dialog on a plain click (#276). */
function PlaceLink({
  href,
  label,
  about,
  close,
}: {
  href: string;
  label: string;
  /** What it opens, where several links say the same. */
  about?: string;
  close: { current: () => void };
}) {
  return (
    <>
      {" "}
      <a
        href={href}
        aria-label={about ? `${label}: ${about}` : undefined}
        onClick={(e) => {
          // A modified or middle click opens the place elsewhere: this dialog stays.
          if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey)
            close.current();
        }}
      >
        {label}
      </a>
    </>
  );
}

/** How long Add waits after typing stops before it asks what the links are. */
export const CHECK_DELAY_MS = 400;

const WHAT_LABEL: Record<LinkChoice["what"], string> = {
  reading: "Save to Reading",
  reference: "Save to Reference",
  subscribe: "Subscribe",
  kept: "Leave it as it is",
};

/** One link and what Save does with it: a choice of Reading, Reference, or its source. */
function LinkPlan({
  link,
  facts,
  failed,
  choice,
  onChoose,
  close,
}: {
  link: string;
  /** Undefined while the link is being checked. */
  facts: LinkFacts | undefined;
  /** Its check failed: it is offered as a page, and Save checks it again. */
  failed: boolean;
  choice: LinkChoice;
  onChoose: (what: LinkChoice["what"]) => void;
  close: { current: () => void };
}) {
  const { source, kept } = facts ?? {};
  const name = shortLink(link);
  const subscribeLabel = source
    ? `Subscribe to ${source.title ?? (source.self ? name : "its feed")} (${heard(source.label)})`
    : null;
  return (
    <li className={kept && !source ? "link-plan-row is-kept" : "link-plan-row"}>
      <span className="link-plan-link" title={link}>
        {name}
      </span>
      {/* A page that is kept has nothing to choose, unless it also names a feed. */}
      {kept && !source ? null : (
        <label>
          <span className="visually-hidden">What to do with {name}</span>
          <select
            value={choice.what}
            onChange={(e) => onChoose(e.target.value as LinkChoice["what"])}
          >
            {subscribeLabel ? <option value="subscribe">{subscribeLabel}</option> : null}
            {kept ? (
              <option value="kept">{WHAT_LABEL.kept}</option>
            ) : (
              <>
                <option value="reading">{WHAT_LABEL.reading}</option>
                <option value="reference">{WHAT_LABEL.reference}</option>
              </>
            )}
          </select>
        </label>
      )}
      {kept ? (
        <span className="meta">
          {keptLine(kept.shelf)}
          <PlaceLink
            href={`/items/${encodeURIComponent(kept.id)}`}
            label="Open it"
            about={kept.title ?? name}
            close={close}
          />
        </span>
      ) : null}
      {facts === undefined ? <span className="meta">Checking…</span> : null}
      {failed ? <span className="meta">Not checked yet: Save tries again.</span> : null}
    </li>
  );
}

/** A link as a row shows it: host and path, without the scheme or a trailing slash. */
function shortLink(link: string): string {
  try {
    const url = new URL(link);
    return `${url.host.replace(/^www\./, "")}${url.pathname === "/" ? "" : url.pathname}`;
  } catch {
    return link;
  }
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
