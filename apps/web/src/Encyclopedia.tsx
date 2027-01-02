import { heard } from "@library/i18n";
/**
 * The Encyclopedia (milestone 12; decisions 213 to 216): the knowledge base the Librarian writes
 * from the library. Its home lists pages by kind and Topic with the latest changes; a page shows
 * its body with a citation after every sentence, the sources, links to other pages, the owner's
 * comments and their threads, the owner's own notes, and its revisions. The owner never edits a
 * page: a comment asks the Librarian to revise it.
 */
import { type PagePart, pageLines, pagePassage, pageWords } from "@library/reader/page";
import { formatTime } from "@library/reader/text";
import type {
  CitedPassage as CitedWords,
  CommentKind,
  CommentMark,
  CommentMove,
  CommentWaits,
  EncyclopediaIndex,
  Item,
  Note,
  Page,
  PageCitation,
  PageComment,
  PageDoubt,
  PageDoubtWhy,
  PageRevision,
  PageSummary,
  Shelf,
} from "@library/schema";
import { WEBMCP_AGENT_NAME } from "@library/schema";
import {
  type FormEvent,
  Fragment,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { asTyped } from "./address";
import { Status } from "./announce";
import type { Api } from "./api";
import { useBarsAway } from "./bars";
import { CitedPassage, type Pressed } from "./CitedPassage";
import { DropZone } from "./DropZone";
import { libraryChanged, onMarked } from "./events";
import { Icon } from "./Icon";
import { ActionRow, useItemActions, useSettled } from "./ItemActions";
import { ItemRow } from "./ItemRow";
import { Empty, Failure, Loading, Menu, PageHeader } from "./Layout";
import { LibrarianSwitch } from "./Librarian";
import { movesFor, SHELF_LABEL } from "./Library";
import { wordsHash } from "./linked-passage";
import { NoteEditor } from "./NoteEditor";
import { notify } from "./notify";
import { Popover } from "./Popover";
import { markedRuns, markSentences, titleLinks } from "./page-marks";
import { appendNew, usePages } from "./paging";
import { selectedWords } from "./passage";
import { useRowFocus } from "./row-focus";
import { usePageTitle } from "./title";
import { useMedia } from "./use-media";
import { isoDay, Time } from "./when";

export const pageHref = (id: string) => `/encyclopedia/${encodeURIComponent(id)}`;

/** What a page said at one of its revisions. */
export const revisionHref = (id: string, revision: number) =>
  `${pageHref(id)}?revision=${revision}`;

/** What a revision was, in plain words: said after a page's name, and of a revision in its list. */
export const CAUSES: Record<string, string> = {
  migration: "carried over",
  source: "written from the item",
  compile: "new material added",
  upkeep: "tidied up",
  comment: "revised after a comment",
  chat: "revised from Chat",
  deletion: "a source was deleted",
  restore: "put back as it was",
  // Said of the page that was split and of each page split out of it; a merge likewise.
  split: "after a split",
  merge: "after a merge",
};

/**
 * How a relation reads from each end (#384). A link says "this page implements that one", so on
 * the other page the same link is listed under what it is from there, "Implemented by", never
 * under the relation's name with "(from)" after it. The catalogue's own relations have both
 * readings here; one the Librarian added has its name, which reads from the page it starts on,
 * and is said whole from the other end ("influenced this page").
 */
const RELATIONS: Record<string, [out: string, back: string]> = {
  supports: ["Supports", "Supported by"],
  contradicts: ["Contradicts", "Contradicted by"],
  extends: ["Extends", "Extended by"],
  example_of: ["Example of", "Examples"],
  implements: ["Implements", "Implemented by"],
  part_of: ["Part of", "Parts"],
  made_by: ["Made by", "Makes"],
  links_to: ["Links to", "Linked from"],
};

export function relationLabel(
  relation: { key: string; name: string },
  direction: "in" | "out",
): string {
  const known = RELATIONS[relation.key];
  if (known) return known[direction === "out" ? 0 : 1];
  const name = relation.name.charAt(0).toUpperCase() + relation.name.slice(1);
  return direction === "out" ? name : `${name} this page`;
}

type Changed = EncyclopediaIndex["recent"][number];

/** Words that stay on one line: a count is not broken in its middle (#387). */
const whole = (words: string) => words.replaceAll(" ", "\u00a0");

/**
 * What the home says under a changed page (decision 829): its kind, what its changes of this
 * week were, and how many there were when more than one; when the latest was follows it, as
 * every age in the app is said (decision 831). A page whose latest change is older says what
 * that one was. The line breaks between its parts and inside the list of what changed, never
 * inside the count.
 */
export function changeLine(changed: Changed, kinds: EncyclopediaIndex["kinds"]): string {
  const causes = changed.causes.length ? changed.causes : [changed.cause];
  return [
    named(kinds.find((k) => k.key === changed.page.kind)?.name) ?? changed.page.kind,
    causes.map((cause) => CAUSES[cause] ?? cause).join(", "),
    changed.changes > 1 ? whole(`${changed.changes} changes this week`) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** How many changed pages lead the home as tiles, with what each page says; the rest are rows. */
export const CHANGED_SHOWN = 6;

/** A sentence's first letter, for a line that begins with a word written small. */
const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/**
 * A kind as a word, where the catalogue's name for it is not at hand (a page by itself): its key
 * as it would be said, "Concept" for `concept`.
 */
/** A kind's name: the ones every library starts with are in the page's language. */
const named = (name: string | undefined) => (name === undefined ? undefined : heard(name));
const kindWord = (key: string) => heard(capital(key.replaceAll("_", " ")));

/** How many pages a find shows at once: with more, the name typed so far says too little. */
export const FOUND_SHOWN = 60;

/** How long typing has to rest before the pages with the name are asked for. */
export const FIND_PAUSE_MS = 250;

/** Where the home is, by its kind and what is typed in its field. */
export function homeHref(kind: string | undefined, find: string): string {
  const query = new URLSearchParams();
  if (kind) query.set("kind", asTyped(kind));
  if (find.trim()) query.set("find", asTyped(find));
  const text = query.toString();
  return text ? `/encyclopedia?${text}` : "/encyclopedia";
}

/**
 * The Encyclopedia's home: a field that finds a page by its name as it is typed, pages by kind,
 * the pages changed latest with what each says, and Topics. What is typed lives in the address
 * (`find`, decision 902), so the way back from a page found returns to what was found.
 */
export function EncyclopediaHome({
  api,
  kind,
  find = "",
  onFind,
}: {
  api: Api;
  kind?: string | undefined;
  /** What the address says is typed in the field. */
  find?: string;
  /** Puts what is typed in the address, in place of the entry it is in. */
  onFind?: (words: string) => void;
}) {
  const [index, setIndex] = useState<EncyclopediaIndex | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The field is the page's own while it is typed in: the address follows it. The address leads
  // only when it changes to something this field did not send (the sidebar's link, a way back).
  const [words, setWords] = useState(find);
  // What the field sent and the address has not said back yet, oldest first.
  const sent = useRef<string[]>([]);
  useEffect(() => {
    const echo = sent.current.indexOf(find);
    if (echo >= 0) {
      // Its own letters coming back, perhaps with earlier ones skipped: the field is ahead.
      sent.current.splice(0, echo + 1);
      return;
    }
    sent.current = [];
    setWords(find);
  }, [find]);
  /** Whether the words came from the keyboard: an address that brings its own is not waited for. */
  const typing = useRef(false);
  const type = (typed: string) => {
    typing.current = true;
    setWords(typed);
    if (!onFind) return;
    sent.current.push(typed);
    onFind(typed);
  };
  const finding = words.trim() !== "";
  // The pages with the name typed: one request once typing rests (#932). What was found before
  // stays until the answer is there, and an answer to older words is not shown.
  const name = words.trim();
  const [found, setFound] = useState<{ name: string; pages: PageSummary[] } | null>(null);
  const [findError, setFindError] = useState<string | null>(null);
  const [findAttempt, setFindAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what was found was of another kind.
  useEffect(() => setFound(null), [kind]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt asks again.
  useEffect(() => {
    setFindError(null);
    if (!name) return setFound(null);
    let current = true;
    const ask = () =>
      api.pages({ q: name, limit: FOUND_SHOWN + 1, ...(kind ? { kind } : {}) }).then(
        ({ pages }) => current && setFound({ name, pages }),
        (e: Error) => current && setFindError(e.message),
      );
    const timer = setTimeout(() => void ask(), typing.current ? FIND_PAUSE_MS : 0);
    typing.current = false;
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [api, name, kind, findAttempt]);
  const searchHref = `/search?${new URLSearchParams({ kind: "page", q: asTyped(words.trim()) })}`;
  const inText = useRef<HTMLAnchorElement>(null);
  const kinds = useRef<HTMLElement>(null);
  // On a phone the kinds are one row that scrolls sideways: the chosen one is brought into it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the row or the kind changes.
  useEffect(() => {
    const row = kinds.current;
    const chosen = row?.querySelector('[aria-current="page"]');
    if (!row || !chosen || row.scrollWidth <= row.clientWidth) return;
    // The row alone moves: the page keeps the place it was given back at.
    const [around, chip] = [row.getBoundingClientRect(), chosen.getBoundingClientRect()];
    const middle = chip.left - around.left + row.scrollLeft - (around.width - chip.width) / 2;
    row.scrollLeft = middle;
  }, [kind, index]);

  const refresh = useCallback(() => {
    api.encyclopedia().then(setIndex, (e: Error) => setError(e.message));
  }, [api]);
  useEffect(refresh, [refresh]);
  const chosen = index?.kinds.find((k) => k.key === kind);

  return (
    <DropZone api={api} onSaved={refresh}>
      <section>
        <PageHeader title="Encyclopedia" tab />
        <LibrarianSwitch current="encyclopedia" />
        <search>
          {/* No button (#387): a name is found as it is typed, and Enter searches what the pages
              say, through the link under what was found, so the app is not loaded again. */}
          <form
            className="search-form"
            action="/search"
            method="get"
            aria-label="Search the Encyclopedia"
            onSubmit={(event) => {
              // Nothing typed is nothing to search for, said by doing nothing.
              if (!finding) event.preventDefault();
              if (!inText.current) return;
              event.preventDefault();
              inText.current.click();
            }}
          >
            <input type="hidden" name="kind" value="page" />
            <label>
              <span className="visually-hidden">Search the Encyclopedia</span>
              <input
                type="search"
                name="q"
                placeholder="Search the Encyclopedia"
                enterKeyHint="search"
                autoComplete="off"
                value={words}
                onChange={(event) => type(event.target.value)}
              />
            </label>
          </form>
        </search>
        {index === null ? (
          error ? (
            <Failure
              message={error}
              onRetry={() => {
                setError(null);
                refresh();
              }}
            />
          ) : (
            <Loading rows={6} />
          )
        ) : (
          <>
            {error && <p role="alert">{error}</p>}
            <nav aria-label="Kinds of page" className="chips kinds" ref={kinds}>
              <a
                className={`chip${kind ? "" : " filled"}`}
                href={homeHref(undefined, words)}
                aria-current={kind ? undefined : "page"}
              >
                All <small>{index.total}</small>
              </a>
              {index.kinds
                .filter((k) => k.pages > 0)
                .map((k) => (
                  <a
                    key={k.key}
                    className={`chip${kind === k.key ? " filled" : ""}`}
                    href={homeHref(k.key, words)}
                    aria-current={kind === k.key ? "page" : undefined}
                  >
                    {named(k.name)} <small>{k.pages}</small>
                  </a>
                ))}
            </nav>
            {finding ? (
              <Found
                words={name}
                found={found}
                error={findError}
                onRetry={() => setFindAttempt((n) => n + 1)}
                kind={kind}
                kinds={index.kinds}
                searchHref={searchHref}
                inText={inText}
              />
            ) : kind ? (
              <KindPages
                key={kind}
                api={api}
                kind={kind}
                name={named(chosen?.name) ?? kind}
                total={chosen?.pages ?? 0}
              />
            ) : index.total === 0 ? (
              <Empty>
                What your library knows, written by the Librarian from what you saved, highlighted
                and noted, every sentence citing its source. It is empty for now and grows as you
                save, highlight and finish what you read: drop a link or a file here to save it.
              </Empty>
            ) : (
              <>
                {/* What the Librarian wrote lately leads, with a sentence of each page: the home
                    of the Encyclopedia shows the Encyclopedia (#377). */}
                {index.recent.length ? (
                  <section aria-label="Recent changes">
                    <h2>Recent changes</h2>
                    <ul className="cards tiles wide">
                      {index.recent.slice(0, CHANGED_SHOWN).map((r) => (
                        <li key={r.page.id}>
                          <a className="tile-title" href={pageHref(r.page.id)}>
                            {r.page.title}
                          </a>
                          {r.page.summary ? (
                            <span className="summary">{r.page.summary}</span>
                          ) : null}
                          <small className="meta">
                            {changeLine(r, index.kinds)} · <Time at={r.createdAt} />
                          </small>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}
                <section aria-label="Topics">
                  <h2>Topics</h2>
                  {index.topics.length === 0 ? (
                    <Empty>No Topics yet.</Empty>
                  ) : (
                    <ul className="cards tiles">
                      {index.topics.map((t) => (
                        <li key={t.page.id}>
                          <a className="tile-title" href={pageHref(t.page.id)}>
                            {t.page.title}
                          </a>
                          {t.pages.length ? (
                            <span className="summary">
                              {t.pages
                                .slice(0, 4)
                                .map((p) => p.title)
                                .join(" · ")}
                            </span>
                          ) : null}
                          <small className="meta">
                            {t.items} {t.items === 1 ? "item" : "items"} · {t.pages.length}{" "}
                            {t.pages.length === 1 ? "page" : "pages"}
                          </small>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                {index.recent.length > CHANGED_SHOWN ? (
                  <section aria-label="Earlier changes">
                    <h2>Earlier changes</h2>
                    <ol className="cards">
                      {index.recent.slice(CHANGED_SHOWN).map((r) => (
                        <li key={r.page.id}>
                          <div className="item-row">
                            <a className="item-title" href={pageHref(r.page.id)}>
                              {r.page.title}
                            </a>
                            <small className="meta">
                              {changeLine(r, index.kinds)} · <Time at={r.createdAt} />
                            </small>
                          </div>
                        </li>
                      ))}
                    </ol>
                  </section>
                ) : null}
              </>
            )}
          </>
        )}
      </section>
    </DropZone>
  );
}

/** The most pages the API answers at once. */
const PAGES_AT_ONCE = 200;

/** The pages of one kind, the latest changed first: a page of the list at a time (#927). */
function KindPages({
  api,
  kind,
  name,
  total,
}: {
  api: Api;
  kind: string;
  name: string;
  /** How many the Encyclopedia has of it. */
  total: number;
}) {
  const [listed, setListed] = useState<PageSummary[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pages = usePages();
  const load = useCallback(
    async (before?: string) => {
      const loading = pages.start(before);
      if (!loading) return;
      try {
        const list = await api.pages({ kind, limit: PAGES_AT_ONCE, ...(before ? { before } : {}) });
        if (!loading.current()) return;
        setListed((shown) => (before && shown ? appendNew(shown, list.pages) : list.pages));
        setNext(list.next);
      } finally {
        loading.done();
      }
    },
    [api, kind, pages],
  );
  const first = useCallback(() => {
    setError(null);
    load().catch((e: Error) => setError(e.message));
  }, [load]);
  useEffect(first, [first]);
  return (
    <section aria-label={name}>
      <h2>{name}</h2>
      {listed === null ? (
        error ? (
          <Failure message={error} onRetry={first} />
        ) : (
          <Loading rows={4} />
        )
      ) : listed.length === 0 ? (
        <Empty>No pages of this kind yet.</Empty>
      ) : (
        <PageTiles pages={listed} label={`${name} pages`} />
      )}
      {listed && next ? (
        <p className="found-more">
          <span>
            {listed.length} of {Math.max(total, listed.length)}
          </span>
          <button
            type="button"
            className="small"
            onClick={() =>
              void load(next).catch((e: Error) =>
                notify({ name: "pages-failed", text: e.message, stays: true }),
              )
            }
          >
            More
          </button>
        </p>
      ) : null}
    </section>
  );
}

/**
 * Pages as tiles. A list of one kind does not say the kind on every tile (#387): its heading
 * did. A list across kinds names each page's kind as the chips do.
 */
function PageTiles({
  pages,
  label,
  kinds,
}: {
  pages: PageSummary[];
  label: string;
  /** The catalogue, where the tiles are of more than one kind. */
  kinds?: EncyclopediaIndex["kinds"];
}) {
  return (
    <ul aria-label={label} className="cards tiles">
      {pages.map((p) => {
        const said = [
          kinds ? (named(kinds.find((k) => k.key === p.kind)?.name) ?? kindWord(p.kind)) : null,
          p.unreadOnly ? "rests on unread sources" : null,
        ].filter(Boolean);
        return (
          <li key={p.id}>
            <a className="tile-title" href={pageHref(p.id)}>
              {p.title}
            </a>
            {p.summary ? <span className="summary">{p.summary}</span> : null}
            {said.length ? <small className="meta">{capital(said.join(" · "))}</small> : null}
          </li>
        );
      })}
    </ul>
  );
}

/** What the field found: the pages whose name holds what was typed, and the way into their text. */
function Found({
  words,
  found: answer,
  error,
  onRetry,
  kind,
  kinds,
  searchHref,
  inText,
}: {
  words: string;
  /** The latest answer, and the words it was asked with: while typing, older ones. */
  found: { name: string; pages: PageSummary[] } | null;
  error: string | null;
  onRetry: () => void;
  kind: string | undefined;
  kinds: EncyclopediaIndex["kinds"];
  searchHref: string;
  inText: RefObject<HTMLAnchorElement | null>;
}) {
  const kindName = kind ? (named(kinds.find((k) => k.key === kind)?.name) ?? kind) : null;
  const settled = answer?.name === words;
  // Nothing was found for the words before: whether the new ones find something is not known yet.
  const found = answer && (settled || answer.pages.length) ? answer.pages : null;
  const more = (found?.length ?? 0) > FOUND_SHOWN;
  const of = kindName ? `${kindName} pages` : "Pages";
  // The way from a page's name into what the pages say: Enter in the field presses it.
  const link = (
    <a ref={inText} className="button small" href={searchHref}>
      Search what the pages say
    </a>
  );
  return (
    <section aria-label="Pages found">
      <h2>
        {of} named “{words}”
      </h2>
      {error ? (
        <Failure message={error} onRetry={onRetry} />
      ) : found === null ? (
        <Loading rows={4} />
      ) : found.length === 0 ? (
        <Empty action={link}>
          No {kindName ? `${kindName} page` : "page"} has “{words}” in its name.
        </Empty>
      ) : (
        <PageTiles
          pages={found.slice(0, FOUND_SHOWN)}
          label="Pages found"
          {...(kind ? {} : { kinds })}
        />
      )}
      {/* Said to a screen reader as the list changes under the field. */}
      <p className="visually-hidden" role="status">
        {found === null || !settled || error
          ? ""
          : more
            ? `More than ${FOUND_SHOWN} pages found`
            : `${found.length} ${found.length === 1 ? "page" : "pages"} found`}
      </p>
      {found?.length === 0 ? null : (
        <p className="found-more">
          {more && !error ? (
            <span>The first {FOUND_SHOWN}: more of the name narrows them.</span>
          ) : null}
          {link}
        </p>
      )}
    </section>
  );
}

/**
 * Where a citation leads: the item, at the highlight or note when it is one. A video moment opens
 * the player at its time (decision 281), and an item at the passage the sentence rests on.
 */
function citationHref(c: PageCitation, passage?: CitedWords | null): string | null {
  if (!c.itemId) return null;
  const item = `/items/${encodeURIComponent(c.itemId)}`;
  if (c.capture?.kind === "video_moment" && c.capture.at !== null)
    return `${item}?t=${Math.floor(c.capture.at)}#highlight-${encodeURIComponent(c.id)}`;
  if (c.type !== "item") return `${item}#${c.type}-${encodeURIComponent(c.id)}`;
  // Words that stand so in the item's text are a place in it; a key point is none (#1025).
  return passage?.verbatim ? `${item}${wordsHash(passage.quote)}` : item;
}

const CAPTURE_NAME = { image: "Image", pdf_region: "PDF region", video_moment: "Video moment" };

/**
 * A page body: ## headings, - lists and paragraphs, shown as text (never as HTML), with each
 * citation as a numbered link to its source.
 */
type PageBodyProps = {
  body: string;
  citations: PageCitation[];
  /** Where a capture's image is served; without it, figures show their description only. */
  mediaUrl?: (highlightId: string) => string;
  /** The pages it links to: the first mention of each one's title leads there (decision 1594). */
  links?: { id: string; title: string }[];
  /** Sentences marked as new, each as it stands in the body. */
  added?: string[];
  /** Shows what a number stands for beside it; without it, the number is a link to its source. */
  onCite?: (pressed: Pressed) => void;
};

export function PageBody(props: PageBodyProps) {
  const { text, sources } = pageParts(props);
  return (
    <>
      {text}
      {sources}
    </>
  );
}

/** A citation's number by itself says nothing in a list of links: it is named by its source (#933). */
const sourceName = (n: number, title: string | null | undefined) =>
  title ? `Source ${n}: ${title}` : `Source ${n}`;

/**
 * A page's text and its numbered Sources, apart, so the page can show the Sources in its rail
 * (milestone 15). Numbers follow the order sources are first cited in the text.
 */
export function pageParts({
  body,
  citations,
  mediaUrl,
  links = [],
  added = [],
  onCite,
}: PageBodyProps): {
  text: ReactNode;
  sources: ReactNode;
  /** Its headings, each with the id it is found at. */
  headings: { id: string; text: string }[];
} {
  const order = new Map<string, number>();
  const byKey = new Map(citations.map((c) => [`${c.type}:${c.id}`, c]));
  const number = (key: string) => {
    if (!order.has(key)) order.set(key, order.size + 1);
    return order.get(key) ?? 0;
  };
  const runs = markedRuns();
  const titled = titleLinks(links);
  const words = (text: string, key: string): ReactNode[] =>
    runs(text).map(({ words, marked }, i) => {
      const said = titled(words).map((part) =>
        typeof part === "string" ? (
          part
        ) : (
          <a key={part.id} href={pageHref(part.id)}>
            {part.title}
          </a>
        ),
      );
      const at = `${key}-${i}`;
      return marked ? <ins key={at}>{said}</ins> : <Fragment key={at}>{said}</Fragment>;
    });
  // An item cited in several places has a passage for each, in the order of the text.
  const places = new Map<string, number>();
  const inline = (parts: PagePart[], key: string): ReactNode[] =>
    parts.map((part, at) => {
      if (typeof part === "string") return words(part, `${key}-${at}`);
      const n = number(part.cite);
      const source = byKey.get(part.cite);
      const place = places.get(part.cite) ?? 0;
      places.set(part.cite, place + 1);
      const passage = source?.passages?.[place] ?? null;
      const href = source ? citationHref(source, passage) : null;
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: static text
        <Fragment key={`${key}-${at}`}>
          {/* Citations side by side read as one mark: 1,2. */}
          {at > 0 && typeof parts[at - 1] !== "string" ? <sup>,</sup> : null}
          <sup className="cite">
            {href ? (
              <a
                href={href}
                title={source?.title ?? undefined}
                aria-label={sourceName(n, source?.title)}
                aria-haspopup={onCite ? "dialog" : undefined}
                onClick={(event) => {
                  // With a key held it is a link like any other, for a tab of its own.
                  if (!onCite || !source || event.metaKey || event.ctrlKey || event.shiftKey)
                    return;
                  event.preventDefault();
                  onCite({ n, source, passage, href, at: event.currentTarget });
                }}
              >
                {n}
              </a>
            ) : (
              n
            )}
          </sup>
        </Fragment>
      );
    });

  const nodes: ReactNode[] = [];
  const headings: { id: string; text: string }[] = [];
  for (const line of pageLines(added.length ? markSentences(body, added) : body)) {
    const k = `n${nodes.length}`;
    if (line.type === "list")
      nodes.push(
        <ul key={k}>
          {line.items.map((entry, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static text
            <li key={i}>{inline(entry, `${k}-${i}`)}</li>
          ))}
        </ul>,
      );
    else if (line.type === "heading") {
      const id = `part-${headings.length + 1}`;
      headings.push({ id, text: line.text });
      nodes.push(
        <h2 key={k} id={id}>
          {line.text}
        </h2>,
      );
    } else if (line.type === "paragraph") nodes.push(<p key={k}>{inline(line.parts, k)}</p>);
    else {
      const id = line.highlight;
      const source = byKey.get(`highlight:${id}`);
      const capture = source?.capture;
      if (!source || !capture) continue;
      const n = number(`highlight:${id}`);
      const href = citationHref(source);
      const at = capture.at;
      nodes.push(
        <figure key={k} className="page-figure" aria-label={CAPTURE_NAME[capture.kind]}>
          {capture.hasMedia && mediaUrl ? (
            <img
              src={mediaUrl(id)}
              alt={capture.description ?? source.quote ?? ""}
              loading="lazy"
            />
          ) : null}
          <figcaption>
            {capture.description || source.quote || CAPTURE_NAME[capture.kind]}{" "}
            <sup className="cite">
              {href ? (
                <a href={href} aria-label={sourceName(n, source.title)}>
                  {n}
                </a>
              ) : (
                n
              )}
            </sup>
            {capture.kind === "video_moment" && at !== null && href ? (
              <>
                {" "}
                <a href={href} className="play">
                  ▶ Play from {formatTime(at)}
                </a>
              </>
            ) : null}
          </figcaption>
        </figure>,
      );
    }
  }
  const cited = [...order.entries()].map(([key, n]) => ({ n, source: byKey.get(key), key }));
  return {
    text: <div className="page-body prose">{nodes}</div>,
    sources: cited.length ? <Sources cited={cited} /> : null,
    headings,
  };
}

interface Cited {
  /** The number the citation carries in the text. */
  n: number;
  key: string;
  /** Missing when what was cited is no longer in the library. */
  source: PageCitation | undefined;
}

/** "1 to 4", "2, 5 and 6" as figures: the numbers of one source's citations, runs joined. */
export function numberRuns(numbers: number[]): string {
  const runs: string[] = [];
  for (let i = 0; i < numbers.length; ) {
    let j = i;
    while (numbers[j + 1] === (numbers[j] as number) + 1) j++;
    // Two neighbours are named one by one; three or more are a run.
    if (j - i >= 2) runs.push(`${numbers[i]}–${numbers[j]}`);
    else for (let k = i; k <= j; k++) runs.push(`${numbers[k]}`);
    i = j + 1;
  }
  return runs.join(", ");
}

/**
 * A page's Sources, one entry an item (decision 822): its title, where it sits and when it was
 * true, the numbers it is cited under, and its highlights and notes folded away behind their
 * count. A page that cites thirty passages of eight items lists eight sources, not the same title
 * thirty times.
 */
function Sources({ cited }: { cited: Cited[] }) {
  const groups = new Map<string, Cited[]>();
  for (const entry of cited) {
    const key = entry.source?.itemId ? `item:${entry.source.itemId}` : entry.key;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return (
    <section aria-label="Sources" className="sources rail-section">
      <h2 className="rail-heading">Sources</h2>
      <ul className="source-groups">
        {[...groups.entries()].map(([key, entries]) => (
          <SourceGroup key={key} entries={entries} />
        ))}
      </ul>
    </section>
  );
}

/** “2 highlights and 1 note”. */
function passagesSaid(highlights: number, notes: number): string {
  if (!notes) return highlights === 1 ? "1 highlight" : `${highlights} highlights`;
  if (!highlights) return notes === 1 ? "1 note" : `${notes} notes`;
  return `${highlights === 1 ? "1 highlight" : `${highlights} highlights`} and ${
    notes === 1 ? "1 note" : `${notes} notes`
  }`;
}

function SourceGroup({ entries }: { entries: Cited[] }) {
  // The item itself where the page cites it, or else the first passage, names the group.
  const head = (entries.find((e) => e.source?.type === "item") ?? entries[0])?.source;
  const passages = entries.filter(
    (e): e is Cited & { source: PageCitation } =>
      e.source !== undefined && e.source.type !== "item",
  );
  const highlights = passages.filter((e) => e.source.type === "highlight").length;
  const notes = passages.length - highlights;
  const headAsOf = head?.asOf ? asOfText(head.asOf) : null;
  return (
    <li>
      <span className="source-numbers">
        <span className="visually-hidden">Cited as </span>
        {numberRuns(entries.map((e) => e.n))}
      </span>
      <div>
        <div className="source-head">
          <p className="source-title">
            {head?.itemId ? (
              <a href={`/items/${encodeURIComponent(head.itemId)}`}>{head.title ?? "Item"}</a>
            ) : (
              <span>{head?.title ?? "No longer in the library"}</span>
            )}
          </p>
          {head?.shelf || headAsOf ? (
            <small className="meta">
              {[head?.shelf ? SHELF_LABEL[head.shelf] : null, headAsOf].filter(Boolean).join(" · ")}
            </small>
          ) : null}
        </div>
        {passages.length ? (
          <details>
            <summary>{passagesSaid(highlights, notes)}</summary>
            <ol>
              {passages.map(({ n, source, key }) => {
                const href = citationHref(source);
                const asOf = source.asOf ? asOfText(source.asOf) : null;
                const said =
                  source.quote ||
                  source.capture?.description ||
                  (source.capture ? CAPTURE_NAME[source.capture.kind] : null);
                return (
                  <li key={key} value={n}>
                    {said ? <q>{said}</q> : null}{" "}
                    <small className="meta">
                      your {source.type}
                      {/* A note has its own day; a highlight's is its item's, said above. */}
                      {asOf && asOf !== headAsOf ? `, ${asOf}` : ""}
                      {href ? " · " : ""}
                    </small>
                    {href ? <a href={href}>Open</a> : null}
                  </li>
                );
              })}
            </ol>
          </details>
        ) : null}
      </div>
    </li>
  );
}

/** When what a source says was true (decision 327), as the Sources list shows it. */
export function asOfText(asOf: NonNullable<PageCitation["asOf"]>): string {
  // The day dates what the source says, so it names its year also when that is this year.
  const when = isoDay(asOf.day, { dated: true }) ?? asOf.day;
  return asOf.basis === "published"
    ? `published ${when}`
    : asOf.basis === "written"
      ? `written ${when}`
      : `saved ${when}`;
}

const KINDS: { kind: CommentKind; mark?: CommentMark; label: string }[] = [
  { kind: "correction", label: "Correction" },
  { kind: "suggestion", label: "Suggestion" },
  { kind: "question", label: "Question" },
  { kind: "mark", mark: "key", label: "Mark as key" },
  { kind: "mark", mark: "doubt", label: "Mark as doubtful" },
];

function CommentForm({
  passage,
  field,
  onClear,
  onSend,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  passage: { quote: string; prefix: string; suffix: string } | null;
  onClear: () => void;
  onSend: (choice: (typeof KINDS)[number], body: string) => Promise<void>;
}) {
  const [choice, setChoice] = useState(0);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const picked = KINDS[choice];
    if (!picked || !body.trim()) return;
    setBusy(true);
    try {
      await onSend(picked, body.trim());
      setBody("");
    } catch {
      // Not sent: the page says why, and the comment stays to send again (#274).
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="comment-form card" onSubmit={submit} aria-label="New comment">
      <p className="meta">
        {passage ? (
          <>
            On the passage <q>{passage.quote}</q>{" "}
            <button type="button" className="link" onClick={onClear}>
              Comment on the whole page instead
            </button>
          </>
        ) : (
          "On the whole page. Select a passage to comment on it."
        )}
      </p>
      <fieldset className="chips">
        <legend className="visually-hidden">Kind of comment</legend>
        {KINDS.map((k, i) => (
          <label key={k.label} className={`chip${choice === i ? " filled" : ""}`}>
            <input
              type="radio"
              name="comment-kind"
              className="visually-hidden"
              checked={choice === i}
              onChange={() => setChoice(i)}
            />
            {k.label}
          </label>
        ))}
      </fieldset>
      <label>
        <span className="visually-hidden">Your comment</span>
        <textarea
          ref={field}
          rows={3}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="What should the Librarian know or change? To archive, mark as read or delete an item, say so."
        />
      </label>
      <button type="submit" disabled={busy || !body.trim()}>
        {busy ? "Sending…" : "Send to the Librarian"}
      </button>
    </form>
  );
}

const MOVED: Record<CommentMove["action"], string> = {
  archive_item: "Archived",
  mark_done: "Marked as read",
  move_to_deleted: "Moved to Deleted",
};

/**
 * The items the Librarian moved for a comment, each with Undo, and Delete for one it archived
 * (walkthrough 5: the deprecated repo goes to the Archive, and Delete is one button away).
 */
function CommentMoves({
  api,
  moves,
  onChange,
}: {
  api: Api;
  moves: CommentMove[];
  onChange: () => void;
}) {
  const [message, setMessage] = useState<string | null>(null);
  async function act(step: () => Promise<string>) {
    try {
      setMessage(await step());
      onChange();
    } catch (e) {
      setMessage((e as Error).message);
    }
  }
  if (!moves.length) return null;
  return (
    <div className="comment-moves">
      <ul>
        {moves.map((move) => (
          <li key={move.activityId}>
            <span>
              {move.undone ? "Undone: " : ""}
              {MOVED[move.action]}:{" "}
              <a href={`/items/${encodeURIComponent(move.itemId)}`}>{move.title}</a>
            </span>
            {move.undone ? null : (
              <span className="page-actions">
                {/* A move of an item that was deleted since cannot be undone here. */}
                {move.shelf === null && move.action !== "move_to_deleted" ? null : (
                  <button
                    type="button"
                    onClick={() =>
                      act(async () => {
                        await api.undo(move.activityId);
                        return `Undone: “${move.title}” is back where it was.`;
                      })
                    }
                  >
                    Undo
                  </button>
                )}
                {move.action === "archive_item" && move.shelf === "stacks" ? (
                  <button
                    type="button"
                    className="danger"
                    onClick={() =>
                      act(async () => {
                        await api.deleteItem(move.itemId);
                        return `Moved “${move.title}” to Deleted. Restore it from Deleted.`;
                      })
                    }
                  >
                    Delete
                  </button>
                ) : null}
              </span>
            )}
          </li>
        ))}
      </ul>
      {message ? <Status>{message}</Status> : null}
    </div>
  );
}

/** Why a comment has no answer yet (#1023). */
const WAITS: Record<CommentWaits | "asked", string> = {
  asked: "waiting for the Librarian",
  answering: "the Librarian is answering",
  resting: "the Librarian is resting, and answers when it is back",
  again: "not answered yet: the Librarian tries again by itself",
};

/** What of a sentence its sources do not say (decision 1832). */
const DOUBTS: Record<PageDoubtWhy, string> = {
  figure: "Only the summary of a source gives this figure, not its own words.",
  name: "Its sources do not give this name.",
  wording: "Its sources say it in quite other words.",
};

/** The sentences of a page to check against their sources, each with the way to say so. */
function Doubts({
  doubts,
  onComment,
}: {
  doubts: PageDoubt[];
  onComment: (words: string) => void;
}) {
  if (!doubts.length) return null;
  return (
    <section aria-label="To check" className="doubts rail-section">
      <h2 className="rail-heading">To check</h2>
      <p className="muted">The Librarian holds these against their sources again by itself.</p>
      <ul className="rail-list">
        {doubts.map(({ sentence, why }) => {
          const words = pageWords(sentence);
          return (
            <li key={sentence}>
              <q>{words}</q>
              <small className="meta">{DOUBTS[why]}</small>
              <button
                type="button"
                className="quiet-action"
                aria-label={`Comment on “${words}”`}
                onClick={() => onComment(words)}
              >
                Comment
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function CommentThread({
  api,
  comment,
  onReply,
  onChange,
}: {
  api: Api;
  comment: PageComment;
  onReply: (body: string) => Promise<void>;
  onChange: () => void;
}) {
  const [reply, setReply] = useState("");
  const [replying, setReplying] = useState(false);
  const label = KINDS.find(
    (k) => k.kind === comment.kind && (k.mark ?? null) === comment.mark,
  )?.label;
  return (
    <li className={`comment ${comment.state}`}>
      <p className="meta">
        <strong>{label ?? comment.kind}</strong>
        {comment.author === "assistant"
          ? ` · from ${
              comment.origin?.via === "mcp"
                ? comment.origin.clientName
                : comment.origin?.via === "webmcp"
                  ? WEBMCP_AGENT_NAME.toLowerCase()
                  : "an outside assistant"
            }`
          : ""}{" "}
        · {comment.state === "answered" ? "answered" : WAITS[comment.waits ?? "asked"]}
      </p>
      {comment.quote ? (
        <blockquote>
          {comment.quote}
          {comment.anchored ? null : <small className="meta"> (no longer in the page)</small>}
        </blockquote>
      ) : null}
      <ol className="messages">
        {comment.messages.map((m) => (
          <li key={m.id} className={m.author}>
            <small className="meta">
              {m.author === "librarian" ? "Librarian" : m.author === "owner" ? "You" : "Assistant"}
              {m.revision ? ` · revision ${m.revision}` : ""}
            </small>
            <p>{m.body}</p>
          </li>
        ))}
      </ol>
      <CommentMoves api={api} moves={comment.moves} onChange={onChange} />
      <form
        className="reply"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!reply.trim() || replying) return;
          // Cleared only once sent: a failed reply (shown by the page) stays to send again (#274).
          setReplying(true);
          try {
            await onReply(reply.trim());
            setReply("");
          } catch {
            // The page says what went wrong.
          } finally {
            setReplying(false);
          }
        }}
      >
        <label>
          <span className="visually-hidden">Reply</span>
          <input value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Reply" />
        </label>
        <button type="submit" disabled={!reply.trim() || replying}>
          Reply
        </button>
      </form>
    </li>
  );
}

const SHELF_DONE: Record<Shelf, string> = {
  reading: "Moved back to Reading.",
  reference: "Kept as reference.",
  done: "Marked as read.",
  stacks: "Archived.",
};

/** A source page's item and its own actions (decision 224). */
function SourceItem({ api, item, onChange }: { api: Api; item: Item; onChange: () => void }) {
  const [message, setMessage] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** Moves or deletes the item; a failure is said here, and the shelf counts follow (#274). */
  async function change(run: () => Promise<unknown>, done: string) {
    setFailed(null);
    try {
      await run();
    } catch (e) {
      setMessage(null);
      setFailed((e as Error).message);
      return;
    }
    setMessage(done);
    libraryChanged();
    onChange();
  }
  return (
    <section aria-label="The item" className="card source-item">
      <ItemRow item={item} />
      <div className="page-actions">
        {movesFor(item.shelf).map((move) => (
          <button
            key={move.to}
            type="button"
            onClick={() =>
              void change(
                () => api.moveToShelf(item.id, move.to),
                move.to === "reading" && item.shelf === "done"
                  ? "Marked as unread."
                  : SHELF_DONE[move.to],
              )
            }
          >
            {move.label}
          </button>
        ))}
        <button
          type="button"
          className="danger"
          onClick={() =>
            void change(
              () => api.deleteItem(item.id),
              "Moved to Deleted. Restore it from Deleted to bring its pages back.",
            )
          }
        >
          Delete
        </button>
      </div>
      {message ? <Status>{message}</Status> : null}
      {failed ? <p role="alert">{failed}</p> : null}
    </section>
  );
}

/** How many of a Topic's items its page lists before it is asked for all of them. */
export const TOPIC_ITEMS_SHOWN = 5;

/**
 * A Topic's items under its page: the first five, and the rest on request (decision 822). A
 * list of forty rows under the text kept the page's end two screens further down.
 */
function TopicItems({ api, items: read }: { api: Api; items: Item[] }) {
  const items = useSettled(read);
  const actions = useItemActions(api);
  const list = useRef<HTMLUListElement>(null);
  useRowFocus(list);
  const [all, setAll] = useState(false);
  // One or two more than five are simply shown: a button to reveal two rows is not worth a press.
  const few = items.length <= TOPIC_ITEMS_SHOWN + 2;
  const shown = all || few ? items : items.slice(0, TOPIC_ITEMS_SHOWN);
  return (
    <section aria-label="Items in this Topic" className="topic-items">
      <h2>Items in this Topic</h2>
      <ul className="cards" ref={list}>
        {shown.map((item) => (
          <ActionRow key={item.id} item={item} actions={actions} />
        ))}
      </ul>
      {few ? null : (
        <button type="button" aria-expanded={all} onClick={() => setAll((open) => !open)}>
          {all ? "Show the first five" : `Show all ${items.length}`}
        </button>
      )}
      {actions.dialog}
    </section>
  );
}

/**
 * How long a page with a comment waiting for the Librarian waits before each look for the answer:
 * soon at first, and then as often as the last of them for as long as it is on screen (#930).
 */
export const ANSWER_LOOKS_MS = [3_000, 5_000, 10_000, 30_000];

/** From how many headings on a page lists them. */
const CONTENTS_FROM = 3;

/**
 * The revision that can be taken back now: the latest change that stands. What is under it can be
 * once it is undone (decision 1591), and what an undo wrote is no change of its own. The first
 * revision is the page itself, and one a deletion made comes back with what was deleted.
 */
export function undoableRevision(page: Page): PageRevision | undefined {
  if (page.status !== "active") return undefined;
  const latest = page.revisions.find((r) => !r.undone && !(r.cause === "restore" && !r.activityId));
  return latest?.activityId && latest.revision > 1 && latest.cause !== "deletion"
    ? latest
    : undefined;
}

/** One page of the Encyclopedia. */
export function EncyclopediaPage({ api, pageId }: { api: Api; pageId: string }) {
  const [page, setPage] = useState<Page | null>(null);
  usePageTitle(page?.title);
  useBarsAway();
  const [error, setError] = useState<string | null>(null);
  const [passage, setPassage] = useState<{ quote: string; prefix: string; suffix: string } | null>(
    null,
  );
  const bodyRef = useRef<HTMLDivElement>(null);
  const commentField = useRef<HTMLTextAreaElement>(null);
  /** A passage is selected just now, by a finger or not: the panel beside it is shown. */
  const [selecting, setSelecting] = useState<"finger" | "pointer" | null>(null);
  const [undoing, setUndoing] = useState(false);
  /** The number that was pressed in the text: what it stands for is shown beside it. */
  const [cited, setCited] = useState<Pressed | null>(null);
  /** Where the rail is under the text, the contents are above it, folded. */
  const narrow = useMedia("(max-width: 1100px)");
  /** The note whose field is open: its row's menu asks for it. */
  const [noting, setNoting] = useState<string | null>(null);

  // Every look at the page takes a number, and only the latest one's answer is shown: a poll that
  // returns after a refresh (from Undo or Delete) cannot put the older page back.
  const latest = useRef(0);
  const load = useCallback(() => {
    const n = ++latest.current;
    return api.page(pageId).then((p) => {
      if (n === latest.current) setPage(p);
    });
  }, [api, pageId]);
  // Something done on the page that did not work is said in a notice, in sight wherever the page
  // is scrolled to, as in the reader (decision 907): a comment is sent from under the text, far
  // from the line above the title that said so before. Only a page that could not be loaded at
  // all is said in the page, where its text would be.
  const fail = useCallback((e: unknown) => {
    notify({ name: "page-failed", text: (e as Error).message, stays: true });
  }, []);
  const shown = useRef(false);
  shown.current = page !== null;
  const refresh = useCallback(
    () => load().catch((e: Error) => (shown.current ? fail(e) : setError(e.message))),
    [load, fail],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);
  // The browser's agent commented on the page, or its comment was undone (decision 1864).
  useEffect(() => onMarked(pageId, () => void refresh()), [pageId, refresh]);
  // Once the page is on screen it was opened (decision 1281). Nothing waits for the answer.
  const there = page !== null;
  useEffect(() => {
    if (there) void api.openedPage(pageId).catch(() => {});
  }, [api, pageId, there]);

  // While a comment waits for the Librarian, look again, less often as time goes, so its answer and
  // the revised page appear without a reload. A hidden page does not look, and looks at once when
  // it is shown again or the connection is back, however long that took (#930). A failed look is
  // ignored: the page stays as it is.
  // The comments waiting for an answer (new or reopened by a reply); a new one starts the clock again.
  const waiting =
    page?.comments
      .filter((c) => c.state !== "answered")
      .map((c) => c.id)
      .join(" ") ?? "";
  useEffect(() => {
    if (!waiting) return;
    let looks = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => {
      clearTimeout(timer);
      const wait = ANSWER_LOOKS_MS[Math.min(looks++, ANSWER_LOOKS_MS.length - 1)];
      timer = setTimeout(look, wait);
    };
    const look = () => {
      if (document.hidden) return clearTimeout(timer);
      load().catch(() => {});
      next();
    };
    next();
    document.addEventListener("visibilitychange", look);
    window.addEventListener("online", look);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("online", look);
    };
  }, [waiting, load]);

  // A selection inside the body becomes the passage the next comment is on. The document says
  // that it changed however it was made: with a mouse, a finger's handles or a keyboard (#928).
  const text = page?.body ?? "";
  useEffect(() => {
    if (!text) return;
    let finger = false;
    const onDown = (event: PointerEvent) => {
      finger = event.pointerType === "touch";
    };
    const onKey = () => {
      finger = false;
    };
    const pick = () => {
      const body = bodyRef.current;
      const selected = body ? selectedWords(body, document.getSelection()) : null;
      setSelecting(selected ? (finger ? "finger" : "pointer") : null);
      // Gone again, as when the comment's field is pressed: the passage stays the comment's.
      if (selected) setPassage(pagePassage(text, selected.words, selected.before));
    };
    document.addEventListener("pointerdown", onDown, { capture: true });
    document.addEventListener("keydown", onKey, { capture: true });
    document.addEventListener("selectionchange", pick);
    return () => {
      document.removeEventListener("pointerdown", onDown, { capture: true });
      document.removeEventListener("keydown", onKey, { capture: true });
      document.removeEventListener("selectionchange", pick);
    };
  }, [text]);

  // A link to a note of the page (from Search) leads to the note, once the page is there.
  useEffect(() => {
    if (!there || !window.location.hash.startsWith("#note-")) return;
    document
      .getElementById(decodeURIComponent(window.location.hash.slice(1)))
      ?.scrollIntoView?.({ block: "center" });
  }, [there]);

  function commentOnPassage() {
    setSelecting(null);
    commentField.current?.focus({ preventScroll: true });
    commentField.current?.form?.scrollIntoView?.({ block: "center" });
  }

  async function undoRevision(revision: PageRevision) {
    if (!revision.activityId) return;
    setUndoing(true);
    try {
      await api.undo(revision.activityId);
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setUndoing(false);
    }
  }

  async function saveNote(existing: Note | null, body: string) {
    try {
      if (existing) await api.editNote(existing.id, body);
      else await api.addNote({ targetType: "page", targetId: pageId, body });
    } catch (e) {
      fail(e);
      // The note field stays open with what was typed (#274).
      throw e;
    }
    await refresh();
  }

  async function removeNote(note: Note) {
    try {
      await api.deleteNote(note.id);
      // The row's field goes with its note.
      setNoting((open) => (open === note.id ? null : open));
      await refresh();
    } catch (e) {
      fail(e);
    }
  }

  const groups = new Map<string, Page["links"]>();
  for (const link of page?.links ?? []) {
    const name = relationLabel(link.relation, link.direction);
    groups.set(name, [...(groups.get(name) ?? []), link]);
  }

  const sendComment = async (choice: (typeof KINDS)[number], body: string) => {
    try {
      await api.commentOnPage(pageId, {
        kind: choice.kind,
        ...(choice.mark ? { mark: choice.mark } : {}),
        body,
        ...(passage ? { passage } : {}),
      });
    } catch (e) {
      fail(e);
      // The form keeps the comment that was typed (#274).
      throw e;
    }
    setPassage(null);
    await refresh();
  };

  if (!page) {
    return (
      <article className="reader-page encyclopedia-page">
        {error ? (
          <Failure
            message={error}
            onRetry={() => {
              setError(null);
              void refresh();
            }}
          />
        ) : (
          <Loading rows={8} label="Loading the page…" />
        )}
      </article>
    );
  }

  const parts = page.body
    ? pageParts({
        body: page.body,
        citations: page.citations,
        mediaUrl: api.captureMediaUrl,
        links: page.links.map((link) => link.page),
        onCite: setCited,
      })
    : null;

  // A page of three parts or more lists them, each leading to its heading (#931).
  const contents =
    parts && parts.headings.length >= CONTENTS_FROM ? (
      <ol className="rail-links">
        {parts.headings.map(({ id, text }) => (
          <li key={id}>
            <div>
              <a href={`#${id}`}>{text}</a>
            </div>
          </li>
        ))}
      </ol>
    ) : null;
  const undoable = undoableRevision(page);

  // The text column with a rail (milestone 15). The comment box comes straight under the text,
  // and the rail puts what is the member's own first: related pages, their notes and the comment
  // threads, then the Sources and the revisions (decision 822).
  return (
    <article className="reader-page encyclopedia-page">
      <nav className="reader-bar" aria-label="Page">
        <a className="icon-button" href="/encyclopedia" aria-label="Back to the Encyclopedia">
          <Icon name="back" size={18} />
        </a>
        <span className="grow" />
        <a className="button small rail-link" href="#page-rail">
          Notes and comments
        </a>
      </nav>
      <div className="reader-layout">
        <div className="reader-main">
          <PageHeader title={page.title} lede={page.summary || undefined} />
          <p className="meta">
            <small>
              {kindWord(page.kind)} · revision {page.revision}
              {page.updatedAt ? (
                <>
                  {" "}
                  · <Time at={page.updatedAt} />
                </>
              ) : null}
            </small>
          </p>
          {page.status === "retired" ? (
            <p className="notice" role="note">
              This page is retired
              {page.mergedInto ? (
                <>
                  : it was merged into{" "}
                  <a href={pageHref(page.mergedInto)}>{page.mergedIntoTitle ?? "another page"}</a>
                </>
              ) : (
                ": nothing in the library supports it any more"
              )}
              .
            </p>
          ) : null}
          {page.unreadOnly ? (
            <p className="notice" role="note">
              Everything this page cites is still unread or in the Archive: it is a first sketch.
            </p>
          ) : null}
          {page.item ? (
            <SourceItem api={api} item={page.item} onChange={() => void refresh()} />
          ) : null}
          {narrow && contents ? (
            <details className="page-contents">
              <summary>Contents</summary>
              {contents}
            </details>
          ) : null}
          <div ref={bodyRef} className="generated">
            {parts ? parts.text : <Empty>The Librarian has not written this page yet.</Empty>}
          </div>
          <CommentForm
            passage={passage}
            field={commentField}
            onClear={() => setPassage(null)}
            onSend={sendComment}
          />
          {page.topicItems.length ? <TopicItems api={api} items={page.topicItems} /> : null}
        </div>
        <aside className="reader-rail" id="page-rail" aria-label="About this page">
          {!narrow && contents ? (
            <section aria-label="Contents" className="page-contents rail-section">
              <h2 className="rail-heading">Contents</h2>
              {contents}
            </section>
          ) : null}
          {groups.size ? (
            <nav aria-label="Related pages" className="page-links rail-section">
              <h2 className="rail-heading">Related</h2>
              {/* Why two pages are related is the Librarian's sentence to the reader, so it is
                  written out, not kept for a pointer that waits over the link (#933). */}
              {[...groups.entries()].map(([name, links]) => (
                <section key={name} aria-label={name}>
                  <h3>{name}</h3>
                  <ul className="rail-links">
                    {links.map((l) => (
                      <li key={l.id}>
                        <div>
                          <a href={pageHref(l.page.id)}>{l.page.title}</a>
                        </div>
                        {l.explanation ? <small className="meta">{l.explanation}</small> : null}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </nav>
          ) : null}
          <section aria-label="Your notes" className="rail-section">
            <h2 className="rail-heading">Your notes</h2>
            <p className="muted">Yours alone: the Librarian never reads or changes them.</p>
            {/* A note is a row, as in the reader's details (decision 835): its words, and one
                menu at its corner with what can be done to it. */}
            {page.notes.length ? (
              <ul aria-label="Notes on this page" className="rail-list">
                {page.notes.map((note) => (
                  <li key={note.id} id={`note-${note.id}`} className="mark-row">
                    <div className="mark-what">
                      <NoteEditor
                        note={note}
                        label="Add note"
                        editing={noting === note.id}
                        onEditing={(on) => setNoting(on ? note.id : null)}
                        onSave={(body) => saveNote(note, body)}
                      />
                    </div>
                    <Menu label="More for this note">
                      <button type="button" onClick={() => setNoting(note.id)}>
                        Edit note
                      </button>
                      <button
                        type="button"
                        className="danger"
                        onClick={() => void removeNote(note)}
                      >
                        Remove note
                      </button>
                    </Menu>
                  </li>
                ))}
              </ul>
            ) : null}
            <NoteEditor
              key={`new-${page.notes.length}`}
              note={null}
              label="Add a note to this page"
              onSave={(body) => saveNote(null, body)}
            />
          </section>
          <Doubts
            doubts={page.doubts ?? []}
            onComment={(words) => {
              setPassage(pagePassage(text, words));
              commentOnPassage();
            }}
          />
          <section aria-label="Comments" className="comments rail-section">
            <h2 className="rail-heading">Comments</h2>
            {page.comments.length ? (
              <ol className="rail-list">
                {page.comments.map((c) => (
                  <CommentThread
                    key={c.id}
                    api={api}
                    comment={c}
                    onReply={async (body) => {
                      try {
                        await api.replyToComment(c.id, body);
                      } catch (e) {
                        fail(e);
                        throw e;
                      }
                      await refresh();
                    }}
                    onChange={() => void refresh()}
                  />
                ))}
              </ol>
            ) : (
              <p className="muted">
                You do not edit a page: comment, and the Librarian revises it from your library and
                answers here.
              </p>
            )}
          </section>
          {parts?.sources}
          {page.revisions.length ? (
            <details className="revisions rail-section">
              <summary>Revisions</summary>
              <ol reversed>
                {page.revisions.map((r) => (
                  <li key={r.revision}>
                    <a href={revisionHref(page.id, r.revision)}>
                      Revision {r.revision} · {CAUSES[r.cause] ?? r.cause} ·{" "}
                      <Time at={r.createdAt} />
                      {r.undone ? " · undone" : null}
                    </a>
                    {r.reason ? <small className="meta">{r.reason}</small> : null}
                    {r === undoable ? (
                      <button
                        type="button"
                        className="small"
                        disabled={undoing}
                        aria-busy={undoing || undefined}
                        aria-label={`Undo revision ${r.revision}`}
                        onClick={() => void undoRevision(r)}
                      >
                        Undo
                      </button>
                    ) : null}
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
        </aside>
      </div>
      {cited ? (
        <CitedPassage
          key={`${cited.n}-${cited.href}`}
          pressed={cited}
          dated={cited.source.asOf ? asOfText(cited.source.asOf) : null}
          onClose={() => setCited(null)}
        />
      ) : null}
      {selecting ? (
        // By a finger the selection has the system's own menu beside it: the panel keeps clear.
        <Popover
          anchor={selecting === "finger" ? () => null : selectionPlace}
          role="toolbar"
          label="Selection"
        >
          <button
            type="button"
            className="primary"
            onMouseDown={(e) => e.preventDefault()}
            onClick={commentOnPassage}
          >
            Comment on this passage
          </button>
        </Popover>
      ) : null}
    </article>
  );
}

/** The last line of what is selected, where the panel sits. */
function selectionPlace(): DOMRect | null {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const lines = selection.getRangeAt(0).getClientRects?.();
  return lines?.length ? (lines[lines.length - 1] as DOMRect) : null;
}

/**
 * The old Topic address: asks which page is the Topic's and goes there (the Topics page is gone,
 * decision 213). `go` takes this address's place.
 */
export function TopicRedirect({
  api,
  topicId,
  go,
}: {
  api: Api;
  topicId: string;
  go: (href: string) => void;
}) {
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const open = useRef(go);
  open.current = go;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt asks again.
  useEffect(() => {
    // Left before the answer came: stay where the reader went instead (#275).
    let current = true;
    setMissing(false);
    setError(null);
    const find = async () =>
      (await api.pages({ kind: "topic", topicId })).pages.find((p) => p.topicId === topicId);
    (async () => {
      let page = await find();
      if (!page && current) {
        // A Topic is given its page when the Encyclopedia is next read, so a new one has none yet.
        await api.encyclopedia();
        page = await find();
      }
      if (!current) return;
      if (page) open.current(pageHref(page.id));
      else setMissing(true);
    })().catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [api, topicId, attempt]);
  if (error) return <Failure message={error} onRetry={() => setAttempt((n) => n + 1)} />;
  return missing ? (
    <Empty>
      This Topic is not in the Encyclopedia. <a href="/encyclopedia">Open the Encyclopedia</a>.
    </Empty>
  ) : (
    <Loading rows={8} label="Opening the Topic…" />
  );
}
