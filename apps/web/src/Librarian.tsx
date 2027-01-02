/**
 * The Librarian's surfaces: Chat (one conversation, decisions 211 and 228), the Bulletin's board of
 * cards (decisions 212 and 229) and the activity log with undo. A card asked for in Chat is the
 * same record on the board and in the answer, so acting on it in one place shows in the other.
 */

import { heard } from "@library/i18n";
import {
  type Activity,
  type ActivityAbout,
  type Card,
  type CardRef,
  CHAT_MOST,
  type ChatMessage,
  type Citation,
  type OutsideSource,
  UNDO_REFUSED,
  WEBMCP_AGENT_NAME,
} from "@library/schema";
import {
  type FormEvent,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Account } from "./account";
import { useAction } from "./action";
import { type ActivityGroup, activityDays } from "./activity-days";
import { type Api, ApiError } from "./api";
import { ChatText, safeAddress } from "./ChatText";
import { keepUnsentWords, unsentWords } from "./chat-words";
import { cardsChanged } from "./events";
import { useGrowingField } from "./growing-field";
import { Empty, Failure, Loading, PageHeader } from "./Layout";
import { hostOf } from "./Library";
import { notify } from "./notify";
import { appendNew, usePages } from "./paging";
import { useCardsSeen } from "./seen";
import { NO_HOVER, useMedia } from "./use-media";
import { dayHeading, Time, timeOfDay } from "./when";

export const KIND_LABEL: Record<Card["kind"], string> = {
  recommendation: "Recommendation",
  acquisition: "Acquisition",
  insight: "Insight",
  contradiction: "Contradiction",
  connection: "Connection",
  source_suggestion: "Source suggestion",
  collection_suggestion: "Collection suggestion",
  encyclopedia_update: "Encyclopedia update",
  changes: "Changes",
  question: "Question",
  recall: "Recall",
};

const ORIGIN_LABEL: Record<NonNullable<Card["acquisition"]>["origin"], string> = {
  periodicals: "From Feeds",
  reference: "Cited in a highlight",
  web_search: "Found on the web",
};

/**
 * What was pressed under a list that is there and did not work: said in a notice, in sight from
 * wherever the page is scrolled to (#918, as decision 907 has it for the reader).
 */
function sayFailure(error: unknown) {
  notify({ name: "librarian-failed", text: (error as Error).message, stays: true });
}

function refHref(ref: CardRef): string | null {
  if (ref.type === "item") return `/items/${encodeURIComponent(ref.id)}`;
  if (ref.type === "topic") return `/topics/${encodeURIComponent(ref.id)}`;
  if (ref.type === "page") return `/encyclopedia/${encodeURIComponent(ref.id)}`;
  if (ref.type === "collection") return `/collections/${encodeURIComponent(ref.id)}`;
  if (ref.type === "activity") return "/activity";
  if (ref.type === "entry") return "/periodicals";
  return null;
}

/** A highlight quoted on a card is cut to this many characters until the owner asks for all of it. */
const QUOTE_SHOWN = 220;

/**
 * A passage a card quotes: a quotation, never a button-like chip (Bulletin round 2), with where it
 * is from when the card sets two against each other.
 */
function Quote({ text, from }: { text: string; from?: { href: string | null; title: string } }) {
  const [whole, setWhole] = useState(false);
  const long = text.length > QUOTE_SHOWN;
  const shown = long && !whole ? `${text.slice(0, QUOTE_SHOWN).replace(/\s+\S*$/, "")}…` : text;
  return (
    <li>
      <blockquote>{shown}</blockquote>
      {from ? (
        <small className="card-quote-from">
          {from.href ? <a href={from.href}>{from.title}</a> : from.title}
        </small>
      ) : null}
      {long ? (
        <button type="button" className="quiet-action" onClick={() => setWhole(!whole)}>
          {whole ? "Show less" : "Show the whole passage"}
        </button>
      ) : null}
    </li>
  );
}

const REF_KIND: Partial<Record<CardRef["type"], string>> = {
  item: "Item",
  page: "Page",
  topic: "Topic",
  collection: "Collection",
  entry: "Feeds",
};

/**
 * What a card is about. Highlights it names are quoted under the card's words, as quotations; the
 * items, pages and Topics it names are a quiet line of links under them, so neither looks like the
 * card's buttons (Bulletin round 2). Highlights are the evidence for a card about an item, and the
 * card's words already say what in them it means: with an item named, they are not quoted again
 * (acceptance round 1).
 */
function Refs({ refs }: { refs: CardRef[] }) {
  // A contradiction or a connection quotes each side, which is what the card is judged by: the
  // two quotes stand under each other, each with its source (decision 1824).
  const sides = refs.filter((ref) => ref.quote);
  if (sides.length) return <Sides sides={sides} others={refs.filter((ref) => !ref.quote)} />;
  return <About refs={refs} />;
}

function Sides({ sides, others }: { sides: CardRef[]; others: CardRef[] }) {
  // What a quote names already is not named again.
  const named = new Set(sides.map((ref) => ref.from?.itemId ?? ref.id));
  return (
    <>
      <ul aria-label="What each says" className="card-quotes">
        {sides.map((ref) => {
          const title = ref.from?.title ?? (ref.type === "highlight" ? null : ref.label);
          const href = ref.from ? refHref({ type: "item", id: ref.from.itemId }) : refHref(ref);
          return (
            <Quote
              key={`${ref.type}:${ref.id}`}
              text={ref.quote ?? ""}
              {...(title ? { from: { href, title } } : {})}
            />
          );
        })}
      </ul>
      <About refs={others.filter((ref) => ref.type !== "highlight" && !named.has(ref.id))} />
    </>
  );
}

function About({ refs }: { refs: CardRef[] }) {
  const fold = refs.some((ref) => ref.type === "item");
  const quotes = fold ? [] : refs.filter((ref) => ref.type === "highlight" && ref.label);
  const links = refs.filter(
    (ref) => ref.type !== "acquisition" && ref.type !== "highlight" && ref.label && refHref(ref),
  );
  return (
    <>
      {quotes.length ? (
        <ul aria-label="Your highlights" className="card-quotes">
          {quotes.map((ref) => (
            <Quote key={ref.id} text={ref.label ?? ""} />
          ))}
        </ul>
      ) : null}
      {links.length ? (
        <ul aria-label="Referenced" className="card-refs">
          {links.map((ref) => (
            <li key={`${ref.type}:${ref.id}`}>
              <small>{REF_KIND[ref.type] ?? ""}</small> <a href={refHref(ref) ?? ""}>{ref.label}</a>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/**
 * One card, on the board or in a Chat answer: its kind, what it says, its actions and Discuss
 * (Chat with the card as its subject). A card that only tells something has one way off the
 * board, Noted; a card that asks for a decision also has Dismiss, which takes it off the board
 * without one (decision 823). `onChange` gets the card after an action. `newest` is the board's
 * first card: it is framed while it is new, the one frame of the board.
 */
export function CardView({
  card,
  api,
  onChange,
  compact = false,
  newest = false,
}: {
  card: Card;
  api: Api;
  onChange?: (card: Card) => void;
  compact?: boolean;
  newest?: boolean;
}) {
  const [shown, setShown] = useState(card);
  // A new card from the parent replaces what is shown. This is done while rendering, not in an
  // effect: a mount effect can run after a quick first click has already been answered, and put
  // the card back as it was before the click (#137).
  const [given, setGiven] = useState(card);
  if (card !== given) {
    setGiven(card);
    setShown(card);
  }
  const [note, setNote] = useState<string | null>(null);
  // A recall card keeps its answer, and the highlight it names, hidden until asked (decision 328).
  const [revealed, setRevealed] = useState(false);
  const { failed: error, run } = useAction({ say: "here" });
  const frame = useRef<HTMLElement>(null);
  /** What came of a button, said to a screen reader: the button that was pressed is gone. */
  const [said, setSaid] = useState("");
  // The button whose action is on its way. The others wait for it, and a second press of it in
  // the same moment, before it is drawn so, is no second request (#920).
  const [busy, setBusy] = useState<string | null>(null);
  const acting = useRef(false);
  const update = (next: Card) => {
    setShown(next);
    onChange?.(next);
    // A card that left the board is new no longer: the sidebar's count follows.
    cardsChanged();
    const end = outcomeOf(next);
    setSaid(`${KIND_LABEL[next.kind]}: ${end ? end.label : "Undone"}.`);
  };
  async function press(key: string, action: () => Promise<void>) {
    if (acting.current) return;
    acting.current = true;
    setBusy(key);
    // The keyboard stays on the card, whose buttons go once it is answered.
    const here = frame.current?.contains(document.activeElement) ?? false;
    await run(action);
    acting.current = false;
    setBusy(null);
    if (here) keepPlace.current = true;
  }
  const keepPlace = useRef(false);
  useEffect(() => {
    if (!keepPlace.current || busy !== null) return;
    keepPlace.current = false;
    const now = document.activeElement;
    if (!now || now === document.body) frame.current?.focus({ preventScroll: true });
  });
  const act = (key: string) =>
    press(key, async () => {
      try {
        const result = await api.actOnCard(shown.id, key);
        update(result.card);
        if (result.itemId) setNote(`/items/${encodeURIComponent(result.itemId)}`);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409) throw error;
        // Answered meanwhile in another window or on the phone: the card says how it ended, and
        // that is no failure. A refusal of any other kind is said.
        const now = await api.card(shown.id).catch(() => null);
        const undone = now?.lines.some((l) => l.undone && `undo:${l.activityId}` === key);
        if (!now || (stands(now) && !undone)) throw error;
        update(now);
      }
    });
  const dismiss = () => press("dismiss", async () => update(await api.dismissCard(shown.id)));
  const onBoard = stands(shown);
  const lineActions = new Map(
    shown.actions.filter((a) => a.key.startsWith("undo:")).map((a) => [a.key.slice(5), a]),
  );
  const acquisition = shown.acquisition;
  const hidden = shown.kind === "recall" && onBoard && !revealed;
  const outcome = outcomeOf(shown);
  const informs = shown.actions.some((a) => a.key === "noted");
  return (
    <article
      ref={frame}
      tabIndex={-1}
      aria-label={KIND_LABEL[shown.kind]}
      className={
        newest && shown.state === "new" ? "card bulletin-card focal" : "card bulletin-card"
      }
      data-card={shown.id}
      data-state={shown.state}
      data-outcome={outcome?.tone}
    >
      <div className="card-head">
        <span className="card-kind">
          {shown.state === "new" ? (
            <span className="new-dot">
              <span className="visually-hidden">New </span>
            </span>
          ) : null}
          {KIND_LABEL[shown.kind]}
        </span>
        {shown.origin === "chat" ? <span className="card-origin">Asked in Chat</span> : null}
        {acquisition ? (
          <span className="card-origin">{ORIGIN_LABEL[acquisition.origin]}</span>
        ) : null}
        {outcome ? (
          <span className="card-outcome">
            <span aria-hidden="true">{OUTCOME_MARK[outcome.tone]} </span>
            {outcome.label}
          </span>
        ) : null}
        {compact ? null : <Time className="card-time" at={shown.createdAt} />}
      </div>
      {acquisition ? (
        <div className="item-row" style={{ marginTop: 8 }}>
          <a className="item-title" href={acquisition.url} rel="noreferrer" target="_blank">
            {acquisition.title ?? acquisition.url}
          </a>
        </div>
      ) : null}
      {/* Whose page it is, before it is opened or accepted. */}
      {acquisition?.title ? (
        <p className="meta" style={{ margin: "-4px 0 8px" }}>
          {hostOf(acquisition.url)}
        </p>
      ) : null}
      <p className="prose">{heard(shown.body)}</p>
      {shown.lines.length ? (
        <ul className="card-lines" aria-label="Changes">
          {shown.lines.map((line) => {
            const undo = lineActions.get(line.activityId);
            return (
              <li key={line.activityId} className={line.undone ? "undone" : undefined}>
                <span>{heard(line.summary)}</span>
                {line.undone ? (
                  <small>Undone</small>
                ) : undo && onBoard ? (
                  <button
                    type="button"
                    className="small"
                    aria-label={`Undo: ${heard(line.summary)}`}
                    aria-busy={busy === undo.key || undefined}
                    disabled={busy !== null}
                    onClick={() => void act(undo.key)}
                  >
                    Undo
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {shown.kind === "recall" && shown.answer && !hidden ? (
        <figure className="recall-answer" aria-label="Answer">
          <figcaption>Your highlight</figcaption>
          <blockquote>
            <mark>{shown.answer}</mark>
          </blockquote>
        </figure>
      ) : null}
      {hidden ? null : <Refs refs={shown.refs} />}
      {onBoard ? (
        <div className="row-actions">
          {hidden ? (
            <button
              type="button"
              className="primary small"
              onClick={() => {
                keepPlace.current = true;
                setRevealed(true);
              }}
            >
              Show the answer
            </button>
          ) : null}
          {(hidden ? [] : shown.actions)
            .filter((a) => !a.key.startsWith("undo:"))
            .map((a, i) => (
              <button
                key={a.key}
                type="button"
                // A filled button decides something; Noted only says the card was read.
                className={i === 0 && a.key !== "noted" ? "primary small" : "small"}
                aria-busy={busy === a.key || undefined}
                disabled={busy !== null}
                onClick={() => void act(a.key)}
              >
                {heard(a.label)}
              </button>
            ))}
          {compact && informs ? null : (
            <span className="card-exits">
              {compact ? null : (
                <a className="quiet-action" href={`/chat?card=${encodeURIComponent(shown.id)}`}>
                  Discuss
                </a>
              )}
              {informs ? null : (
                <button
                  type="button"
                  className="quiet-action"
                  aria-busy={busy === "dismiss" || undefined}
                  disabled={busy !== null}
                  onClick={() => void dismiss()}
                >
                  Dismiss
                </button>
              )}
            </span>
          )}
        </div>
      ) : note ? (
        <p>
          <small>
            <a href={note}>Open the item</a>
          </small>
        </p>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      <p className="visually-hidden" role="status">
        {said}
      </p>
    </article>
  );
}

/** Whether a card still waits on the board. */
const stands = (card: Card) => card.state === "new" || card.state === "seen";

type Tone = "yes" | "no" | "noted" | "set-aside";
const OUTCOME_MARK: Record<Tone, string> = { yes: "✓", no: "✕", noted: "•", "set-aside": "–" };
const OUTCOMES: Record<string, [Tone, string]> = {
  accept: ["yes", "Accepted"],
  decline: ["no", "Declined"],
  read: ["yes", "Back to Reading"],
  subscribe: ["yes", "Subscribed"],
  add: ["yes", "Added to the Collection"],
  keep: ["yes", "Kept"],
  noted: ["noted", "Noted"],
  not_useful: ["set-aside", "Not useful"],
  remembered: ["yes", "Remembered"],
  forgot: ["no", "Forgotten"],
};

/**
 * How a card that left the board ended, shown as a stamp and a coloured edge on a quieted card
 * (Bulletin round 2): a yes in the success colour, a no in the danger colour, Noted in ink, and
 * Dismissed or Faded set aside.
 */
export function outcomeOf(card: Card): { tone: Tone; label: string } | null {
  if (card.state === "dismissed") return { tone: "set-aside", label: "Dismissed" };
  if (card.state === "faded") return { tone: "set-aside", label: "Faded" };
  if (card.state !== "acted") return null;
  const key = card.actedWith ?? "";
  const known = OUTCOMES[key];
  if (known) return { tone: known[0], label: known[1] };
  if (key.startsWith("undo:")) return { tone: "noted", label: "Undone" };
  return { tone: "noted", label: "Done" };
}

/**
 * The Librarian's three places, its Bulletin, Chat and Encyclopedia (decision 850): a switch at
 * the top of each joins them, so a phone, whose tab bar has one Librarian, reaches all three.
 */
const LIBRARIAN_SWITCH = [
  ["bulletin", "/bulletin", "Bulletin"],
  ["chat", "/chat", "Chat"],
  ["encyclopedia", "/encyclopedia", "Encyclopedia"],
] as const;

export function LibrarianSwitch({ current }: { current: "chat" | "bulletin" | "encyclopedia" }) {
  return (
    <nav className="view-tabs librarian-switch" aria-label="Librarian">
      {LIBRARIAN_SWITCH.map(([key, href, label]) => (
        <a key={key} href={href} aria-current={current === key ? "page" : undefined}>
          {label}
        </a>
      ))}
    </nav>
  );
}

type BulletinView = "board" | "history" | "changes";
const BULLETIN_HREF: Record<BulletinView, string> = {
  board: "/bulletin",
  history: "/bulletin?history=true",
  changes: "/bulletin?changes=true",
};

/** The Bulletin tab an address names. */
export function bulletinViewFrom(search: string): BulletinView {
  const params = new URLSearchParams(search);
  if (params.get("changes") === "true") return "changes";
  if (params.get("history") === "true") return "history";
  return "board";
}

/** The Bulletin: a board of cards, and the history of the cards that left it. */
export function BulletinPage({
  api,
  search,
  go,
}: {
  api: Api;
  /** The address's query string, from the router; a new one (Back, the sidebar link) switches tab. */
  search?: string;
  /** Moves to a tab's address through the router; without one, the address is replaced. */
  go?: (href: string) => void;
}) {
  const [view, setView] = useState<BulletinView>(() =>
    bulletinViewFrom(search ?? (typeof window === "undefined" ? "" : window.location.search)),
  );
  useEffect(() => {
    if (search !== undefined) setView(bulletinViewFrom(search));
  }, [search]);
  // The address follows the tab, so a reload, a copied link or Back opens the same one.
  const show = (next: BulletinView) => {
    setView(next);
    if (go) go(BULLETIN_HREF[next]);
    else window.history.replaceState(window.history.state, "", BULLETIN_HREF[next]);
  };
  const history = view === "history";
  return (
    <div>
      <PageHeader title="Bulletin" tab />
      <LibrarianSwitch current="bulletin" />
      <nav className="view-tabs sub-tabs" aria-label="Bulletin views">
        <a
          href={BULLETIN_HREF.board}
          aria-current={view === "board" ? "page" : undefined}
          onClick={(e) => {
            e.preventDefault();
            show("board");
          }}
        >
          Board
        </a>
        <a
          href={BULLETIN_HREF.history}
          aria-current={history ? "page" : undefined}
          onClick={(e) => {
            e.preventDefault();
            show("history");
          }}
        >
          History
        </a>
        <a
          href={BULLETIN_HREF.changes}
          aria-current={view === "changes" ? "page" : undefined}
          onClick={(e) => {
            e.preventDefault();
            show("changes");
          }}
        >
          Recent changes
        </a>
      </nav>
      {view === "changes" ? (
        <ActivityLog api={api} />
      ) : (
        <BulletinCards api={api} history={history} />
      )}
    </div>
  );
}

/**
 * The board or its history. The day's changes card is not shown: what the Librarian changed is
 * under Recent changes, each with Undo (acceptance round 1: the card said nothing on its own).
 */
function BulletinCards({ api, history }: { api: Api; history: boolean }) {
  const [cards, setCards] = useState<Card[] | null>(null);
  // A card is new until the board has shown it for a moment (decision 823).
  const board = useRef<HTMLDivElement>(null);
  const fresh = useMemo(
    () =>
      history || !cards ? null : cards.filter((card) => card.state === "new").map((c) => c.id),
    [cards, history],
  );
  useCardsSeen(api, board, fresh);
  const [next, setNext] = useState<string | null>(null);
  const { failed: error, run } = useAction({ say: "here" });
  const pages = usePages();
  const load = useCallback(
    async (before?: string) => {
      const loading = pages.start(before);
      if (!loading) return;
      try {
        // The day's changes cards are not shown (they are under Recent changes), so a page of
        // nothing else is skipped: pages are read until one has a card to show, or none is left.
        let page = await api.bulletin(before ? { history, before } : { history });
        let shown = page.cards.filter((card) => card.kind !== "changes");
        while (!shown.length && page.next) {
          page = await api.bulletin({ history, before: page.next });
          shown = page.cards.filter((card) => card.kind !== "changes");
        }
        if (!loading.current()) return;
        setCards((earlier) => (before && earlier ? appendNew(earlier, shown) : shown));
        setNext(page.next);
      } finally {
        loading.done();
      }
    },
    [api, history, pages],
  );
  useEffect(() => {
    setCards(null);
    void run(() => load());
  }, [run, load]);
  return (
    <>
      {cards === null ? (
        error ? (
          <Failure message={error} onRetry={() => void run(() => load())} />
        ) : (
          <Loading rows={4} />
        )
      ) : null}
      {cards?.length === 0 ? (
        <Empty>
          {history
            ? "No cards have left the board yet."
            : "Nothing on the board. The Librarian posts a card for what it found and did, one each: act on it, discuss it in Chat, or dismiss it. Untouched cards fade after 7 days."}
        </Empty>
      ) : null}
      <div className="cards bulletin-board" ref={board}>
        {cards?.map((card, i) => (
          <CardView key={card.id} card={card} api={api} newest={!history && i === 0} />
        ))}
      </div>
      {next ? (
        <button type="button" onClick={() => void load(next).catch(sayFailure)}>
          More
        </button>
      ) : null}
    </>
  );
}

function CitationList({ citations }: { citations: Citation[] }) {
  // One link per source (acceptance round 1): an item cited with six highlights is one line, with
  // the highlights counted, not seven links to the same item.
  const sources = new Map<string, { href: string; title: string; highlights: number }>();
  for (const c of citations) {
    const page = c.type === "page";
    const key = page ? `page:${c.id}` : `item:${c.itemId ?? c.id}`;
    const source = sources.get(key) ?? {
      href: page
        ? `/encyclopedia/${encodeURIComponent(c.id)}`
        : `/items/${encodeURIComponent(c.itemId ?? c.id)}`,
      title: c.title ?? "Untitled",
      highlights: 0,
    };
    if (c.type === "highlight") source.highlights += 1;
    sources.set(key, source);
  }
  if (!sources.size) return null;
  return (
    <ol aria-label="Sources" className="citations">
      {[...sources.entries()].map(([key, source]) => (
        <li key={key}>
          {/* One line a source (#388): a long title is cut, and whole under the pointer. */}
          <span className="citation-line">
            <a href={source.href} title={source.title}>
              {source.title}
            </a>
            {source.highlights ? (
              <small className="meta">
                · {source.highlights} {source.highlights === 1 ? "highlight" : "highlights"}
              </small>
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** An answer's text without its citation marks, which are listed as Sources below it. */
function plain(text: string): string {
  return text.replace(/\s*\[(item|highlight|page):[A-Za-z0-9-]+\]/g, "");
}

const isOpen = (message: ChatMessage) =>
  message.status === "pending" || message.status === "answering";

/**
 * How the sentences begin that stood in place of an answer before its reason had a field of its own
 * (`failure`, #995). An answer that failed before then is still in Chat's history.
 */
const WHY_NONE = /^(The Librarian (could not|took \d+ rounds|is resting)|The model returned an)/;

/** Why an answer failed, where it says so. */
const whyFailed = (message: ChatMessage) =>
  message.failure ?? (WHY_NONE.test(message.body) ? message.body : null);

/** Whether anything of the answer was written: where nothing was, its text is the reason why. */
const wasWritten = (message: ChatMessage) =>
  message.body !== "" && !(message.status === "failed" && message.body === whyFailed(message));

/** What asking for the rest of an answer that stopped at its length sends. */
const THE_REST = "Go on with your answer from where it stopped.";

/** The web pages the part from outside the library names as [1], [2], each with its site. */
function OutsideSources({ sources }: { sources: OutsideSource[] }) {
  if (!sources.length) return null;
  return (
    <ol aria-label="Web pages" className="citations">
      {sources.map((source, i) => {
        const href = safeAddress(source.url);
        const title = source.title?.trim() || source.url;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: the text names a page by its place here.
          <li key={i}>
            <span className="citation-line">
              {href ? (
                <a href={href} title={title} target="_blank" rel="noreferrer noopener">
                  {title}
                </a>
              ) : (
                <span>{title}</span>
              )}
              {/* A title is the site's own word: whose it is stands beside it. */}
              {href && source.title ? <small className="meta">· {hostOf(href)}</small> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** So many changes stand under an answer at once; the rest come when asked for. */
const CHANGES_SHOWN = 5;

/** What the Librarian changed while it answered, each with its reason and Undo (#925). */
function AnswerChanges({ api, changes }: { api: Api; changes: Activity[] }) {
  // What was undone here, over the message as it was read.
  const [undone, setUndone] = useState<ReadonlyMap<string, Activity>>(new Map());
  const { undo, final } = useUndo(api, (id, change) =>
    setUndone((now) => {
      const activity = now.get(id) ?? changes.find((a) => a.id === id);
      return activity ? new Map(now).set(id, change(activity)) : now;
    }),
  );
  const [all, setAll] = useState(false);
  if (!changes.length) return null;
  const shown = all ? changes : changes.slice(0, CHANGES_SHOWN);
  return (
    <div className="chat-changes">
      <ul className="activity-rows" aria-label="What the Librarian changed">
        {shown.map((activity) => (
          <ActivityRow
            key={activity.id}
            activity={undone.get(activity.id) ?? activity}
            onUndo={undo}
            final={final}
            inAnswer
          />
        ))}
      </ul>
      {shown.length < changes.length ? (
        <button type="button" className="quiet-action" onClick={() => setAll(true)}>
          Show all {changes.length} changes
        </button>
      ) : null}
    </div>
  );
}

function Message({
  message,
  api,
  onChange,
  onAskAgain,
  onAskRest,
}: {
  message: ChatMessage;
  api: Api;
  onChange: (message: ChatMessage) => void;
  /** Sends the question of an answer that failed once more; absent where there is none to send. */
  onAskAgain?: (() => void) | undefined;
  /** Asks for the rest of an answer that stopped at its length; only the newest can go on. */
  onAskRest?: (() => void) | undefined;
}) {
  const { failed: error, run } = useAction({ say: "here" });
  const author =
    message.author === "owner"
      ? "You"
      : message.author === "librarian"
        ? "Librarian"
        : message.authorName === WEBMCP_AGENT_NAME
          ? `${WEBMCP_AGENT_NAME} (WebMCP)`
          : `${message.authorName ?? "An assistant"} (connected assistant)`;
  const save = () => run(async () => onChange((await api.saveAnswer(message.id)).message));
  const working = isOpen(message);
  const failed = message.status === "failed";
  const written = wasWritten(message);
  const body = useRevealed(written ? message.body : "", working);
  return (
    <li className={`chat-message from-${message.author}`} aria-label={`${author} said`}>
      <div className="chat-author">
        <strong>{author}</strong> <Time at={message.createdAt} say="time" />
      </div>
      {message.subject ? (
        <p className="chat-subject">
          <small>About the card: </small>
          <q>{message.subject.body.slice(0, 160)}</q>
        </p>
      ) : null}
      {working && message.steps.length ? (
        <ul className="chat-steps" aria-label="What the Librarian did">
          {message.steps.map((step, i) => (
            // Steps only grow, so their position is their identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: an append-only list.
            <li key={i}>{step}</li>
          ))}
        </ul>
      ) : null}
      {body ? (
        <div aria-busy={working || undefined}>
          <ChatText
            className="prose chat-text"
            text={plain(body)}
            places={message.author === "librarian"}
          />
        </div>
      ) : null}
      {working ? (
        <p role="status" className="chat-working">
          <span className="chat-working-dot" aria-hidden="true" />
          {message.body ? "Writing…" : "Thinking…"}
        </p>
      ) : null}
      {failed ? (
        <div className="chat-failed">
          <p>
            {written ? "The Librarian stopped before the end of this answer. " : null}
            {heard(whyFailed(message) ?? "") ||
              (written ? null : "The Librarian could not answer.")}
          </p>
          {onAskAgain ? (
            <button type="button" className="small" onClick={onAskAgain}>
              Ask again
            </button>
          ) : null}
        </div>
      ) : null}
      {message.cut && !working ? (
        <div className="chat-cut">
          <p>This answer reached its length limit. There is more to say.</p>
          {onAskRest ? (
            <button type="button" className="small" onClick={onAskRest}>
              Ask for the rest
            </button>
          ) : null}
        </div>
      ) : null}
      <CitationList citations={message.citations} />
      {message.outside ? (
        <aside className="chat-outside" aria-label="From outside the library">
          <strong>From outside the library</strong>
          <ChatText
            className="prose chat-text"
            text={message.outside}
            sources={message.outsideSources}
          />
          <OutsideSources sources={message.outsideSources ?? []} />
        </aside>
      ) : null}
      {working ? null : <AnswerChanges api={api} changes={message.changes ?? []} />}
      {message.cards.length ? (
        <div className="cards">
          {message.cards.map((card) => (
            <CardView key={card.id} card={card} api={api} compact />
          ))}
        </div>
      ) : null}
      {message.author === "librarian" && message.status === "done" && message.citations.length ? (
        message.pageId ? (
          <p>
            <small>
              Saved as{" "}
              <a href={`/encyclopedia/${encodeURIComponent(message.pageId)}`}>an answer page</a>.
            </small>
          </p>
        ) : (
          <button type="button" className="quiet-action" onClick={() => void save()}>
            Save as a page
          </button>
        )
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </li>
  );
}

/** Where the field begins to count what is written in it. */
const COUNT_FROM = CHAT_MOST - 500;
const counted = new Intl.NumberFormat("en");

/**
 * Chat: the one conversation with the Librarian, 7 days of it. Answers stream in as the Librarian
 * works and are stored, so a reload shows them; `cardId` opens it about a card (Discuss).
 */
export function ChatPage({
  api,
  cardId,
  ask,
  onAsk,
}: {
  api: Api;
  cardId?: string | undefined;
  /** Words to open with in the field (Search's "ask the Librarian"). Nothing is sent. */
  ask?: string | undefined;
  /** Called once those words are in the field, so the address can let go of them. */
  onAsk?: (() => void) | undefined;
}) {
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [subject, setSubject] = useState<Card | null>(null);
  // What is written and not sent is there again after a look at something else (#923).
  const user = useContext(Account)?.id ?? "";
  const [draft, setDraft] = useState(() => unsentWords(user));
  const written = useRef(draft);
  written.current = draft;
  useEffect(() => keepUnsentWords(user, draft), [user, draft]);
  const input = useRef<HTMLTextAreaElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the words are taken once, as they arrive.
  useEffect(() => {
    if (!ask?.trim()) return;
    setDraft(ask.trim());
    input.current?.focus();
    onAsk?.();
  }, [ask]);
  useGrowingField(input, draft);
  const [busy, setBusy] = useState(false);
  const { failed: error, run } = useAction({ say: "here" });
  // Why a message was not sent, or a card is not there to discuss: said over the field (#918).
  const [refused, setRefused] = useState<string | null>(null);
  /** Said to a screen reader once an answer ends; its words are never read out as they come. */
  const [said, setSaid] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const put = useCallback((message: ChatMessage) => {
    setMessages((shown) => {
      const list = shown ?? [];
      return list.some((m) => m.id === message.id)
        ? list.map((m) => (m.id === message.id ? message : m))
        : [...list, message];
    });
  }, []);
  /** Bumped by Try again when the conversation could not be loaded. */
  const [attempt, setAttempt] = useState(0);
  // The answers followed while the page is open; leaving it ends every request for them (#275).
  const following = useRef(new Map<string, AbortController>());
  const follow = useCallback(
    (id: string) => {
      following.current.get(id)?.abort();
      const controller = new AbortController();
      following.current.set(id, controller);
      const show = (message: ChatMessage) => {
        put(message);
        if (!isOpen(message))
          setSaid(
            message.status === "done"
              ? "The Librarian answered."
              : wasWritten(message)
                ? "The Librarian stopped before the end of the answer."
                : "The Librarian could not answer.",
          );
      };
      api
        .followAnswer(id, show, controller.signal)
        // Left, or refused: it is followed again when the page is looked at again.
        .catch(() => {})
        .finally(() => {
          if (following.current.get(id) === controller) following.current.delete(id);
        });
    },
    [api, put],
  );
  useEffect(() => {
    const all = following.current;
    return () => {
      for (const controller of all.values()) controller.abort();
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt asks for the load again.
  useEffect(() => {
    void run(async () => {
      const history = await api.chat();
      setMessages(history.messages);
      // An answer still being written when the page opened is followed from where it is.
      for (const m of history.messages) if (isOpen(m)) follow(m.id);
    });
  }, [api, run, follow, attempt]);
  // A phone that slept or a network that changed may leave a stream that says nothing more. So
  // what is open is followed anew when the page is looked at again or the network is back (#917).
  const open = useRef<string[]>([]);
  open.current = messages?.filter(isOpen).map((m) => m.id) ?? [];
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === "visible") for (const id of open.current) follow(id);
    };
    document.addEventListener("visibilitychange", again);
    window.addEventListener("online", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("online", again);
    };
  }, [follow]);
  useEffect(() => {
    // Chat opened without a card is about no card (#275).
    setSubject(null);
    setRefused(null);
    if (!cardId) return;
    let current = true;
    api.card(cardId).then(
      (card) => current && setSubject(card),
      (e: unknown) => {
        if (!current) return;
        const gone = e instanceof ApiError && e.status === 404;
        setRefused(
          gone
            ? "That card is no longer there. What you write here is about no card."
            : `The card could not be read: ${(e as Error).message}`,
        );
      },
    );
    return () => {
      current = false;
    };
  }, [api, cardId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls when the conversation grows.
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end" });
  }, [messages?.length]);
  // While an answer is written, the page follows it, unless the owner scrolled up to read. The
  // effect depends on whether an answer is being written, not on each update to it, so where the
  // owner scrolled to is kept across updates (`atEnd`).
  const writing = messages?.some(isOpen) ?? false;
  const atEnd = useRef(true);
  useEffect(() => {
    if (!writing || typeof ResizeObserver === "undefined") return;
    const list = end.current?.previousElementSibling;
    if (!list) return;
    atEnd.current = true;
    const onScroll = () => {
      atEnd.current =
        window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160;
    };
    const observer = new ResizeObserver(() => {
      if (atEnd.current) end.current?.scrollIntoView?.({ block: "end" });
    });
    observer.observe(list);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", onScroll);
    };
  }, [writing]);
  // One message at a time: a second Enter while one is sent is not a second message (#275).
  const sending = useRef(false);
  /** Sends a message and follows its answer; false when it was not sent, with the reason said. */
  async function say(body: string, card?: string): Promise<boolean> {
    if (sending.current) return false;
    sending.current = true;
    setBusy(true);
    setRefused(null);
    setSaid("");
    try {
      const sent = await api.sendChat(body, card);
      put(sent.message);
      put(sent.answer);
      if (isOpen(sent.answer)) follow(sent.answer.id);
      return true;
    } catch (e) {
      setRefused((e as Error).message);
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const length = draft.trim().length;
  const over = length > CHAT_MOST;
  async function send(event: FormEvent) {
    event.preventDefault();
    if (!length || over) return;
    if (!(await say(draft.trim(), subject?.id))) return;
    // What was typed while it was on its way stays. Kept here too: the page may have been left.
    const now = written.current;
    const rest = now.startsWith(draft) ? now.slice(draft.length).trimStart() : now;
    keepUnsentWords(user, rest);
    setDraft(rest);
    setSubject(null);
  }
  /** The question an answer was to, for asking on: the member's own, never an assistant's. */
  const questionOf = (answer: ChatMessage) =>
    answer.status === "failed" || answer.cut
      ? messages?.find((m) => m.id === answer.replyTo && m.author === "owner")
      : undefined;
  // A device with nothing that hovers has no Shift+Return worth the name: there Return makes a
  // line, and the button beside the field sends (#923).
  const returnIsLine = useMedia(NO_HOVER);
  return (
    <div className="chat">
      <PageHeader title="Chat" tab />
      <LibrarianSwitch current="chat" />
      {messages === null ? (
        error ? (
          <Failure message={error} onRetry={() => setAttempt((n) => n + 1)} />
        ) : (
          <Loading rows={4} />
        )
      ) : null}
      {messages?.length === 0 ? (
        <Empty>
          Ask the Librarian about your library, or tell it what to do: “What have I saved about
          undo?” It keeps 7 days of conversation; standing instructions go to its notes in
          Membership.
        </Empty>
      ) : null}
      <ol className="chat-messages" aria-label="Conversation">
        {messages?.map((m, i) => {
          // A day is said once, over its first message (#388): each message then says its time.
          const day = dayHeading(m.createdAt);
          const before = messages[i - 1];
          const question = questionOf(m);
          return (
            <Fragment key={m.id}>
              {!before || dayHeading(before.createdAt) !== day ? (
                <li className="chat-day">
                  <h2 className="day-label">{day}</h2>
                </li>
              ) : null}
              <Message
                message={m}
                api={api}
                onChange={put}
                onAskAgain={question && (() => void say(question.body, question.subject?.id))}
                onAskRest={
                  question && i === messages.length - 1
                    ? () => void say(THE_REST, question.subject?.id)
                    : undefined
                }
              />
            </Fragment>
          );
        })}
      </ol>
      <div ref={end} className="chat-end" />
      <p className="visually-hidden" role="status">
        {said}
      </p>
      <form className="chat-compose" onSubmit={send}>
        {refused ? <p role="alert">{refused}</p> : null}
        {subject ? (
          <p className="chat-subject">
            <small>Discussing the card: </small>
            <q>{subject.body.slice(0, 160)}</q>{" "}
            <button type="button" onClick={() => setSubject(null)}>
              Clear
            </button>
          </p>
        ) : null}
        <label htmlFor="chat-input" className="visually-hidden">
          Message the Librarian
        </label>
        <div className="inline-form" style={{ marginTop: 0 }}>
          <textarea
            id="chat-input"
            ref={input}
            rows={1}
            placeholder="What have I saved about…"
            enterKeyHint={returnIsLine ? "enter" : "send"}
            aria-describedby={length > COUNT_FROM ? "chat-count" : undefined}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // The Enter that ends an input method's composition is not Send (#275). Safari sends
              // it after compositionend, with isComposing false but keyCode 229.
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                (!returnIsLine || e.metaKey || e.ctrlKey) &&
                !e.nativeEvent.isComposing &&
                e.nativeEvent.keyCode !== 229
              ) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <button type="submit" className="primary" disabled={busy || !length || over}>
            {busy ? "Sending…" : "Send"}
          </button>
        </div>
        {length > COUNT_FROM ? (
          <p id="chat-count" className={over ? "chat-count over" : "chat-count"}>
            {counted.format(length)} of {counted.format(CHAT_MOST)} characters
            {over ? ": too long for Chat. Save a longer text with Add and ask about it here." : ""}
          </p>
        ) : null}
      </form>
    </div>
  );
}

/** Words revealed per step while an answer is being written, and the step in milliseconds. */
const REVEAL_WORDS = 2;
const REVEAL_MS = 40;

/**
 * The text of an answer being written, revealed a few words at a time as it arrives from the
 * stream, so it reads word by word between updates (decision 324). A finished answer, a reduced
 * motion preference or text that changed rather than grew is shown at once.
 */
export function useRevealed(text: string, writing: boolean): string {
  const [shown, setShown] = useState(text);
  const target = useRef(text);
  target.current = text;
  useEffect(() => {
    const still =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (!writing || still || !text.startsWith(shown)) {
      setShown(text);
      return;
    }
    if (shown === text) return;
    const timer = setTimeout(() => {
      const rest = target.current.slice(shown.length);
      const words = rest.match(new RegExp(`^(?:\\s*\\S+){1,${REVEAL_WORDS}}`))?.[0] ?? rest;
      setShown(shown + words);
    }, REVEAL_MS);
    return () => clearTimeout(timer);
  }, [text, writing, shown]);
  return writing ? shown : text;
}

/**
 * Who took an action: an agent role, an assistant connected over MCP, the browser's agent, or the
 * library's owner, whose one line is a page shared with the admin (decision 847).
 */
export function actorOf(activity: Activity): string {
  if (activity.role === "owner") return "You";
  if (activity.origin?.via === "webmcp") return `${WEBMCP_AGENT_NAME} (WebMCP)`;
  if (activity.role === "assistant")
    return `${activity.origin?.via === "mcp" ? activity.origin.clientName : "An assistant"} (connected assistant)`;
  if (activity.origin?.via === "comment") return "Librarian, as you asked in a comment";
  if (activity.origin?.via === "chat") return "Librarian, as you asked in Chat";
  return activity.role === "publicist" ? "Publicist" : "Librarian";
}

/** What was changed, as the app's places name it; the Library is everything no other place holds. */
const ABOUT_CHIPS: [ActivityAbout | "", string][] = [
  ["", "Everything"],
  ["library", "Library"],
  ["encyclopedia", "Encyclopedia"],
  ["periodicals", "Feeds"],
  ["writing", "Writing desk"],
];

const ROLES: [Activity["role"] | "", string][] = [
  ["", "By everyone"],
  ["librarian", "By the Librarian"],
  ["publicist", "By the Publicist"],
  ["assistant", "By assistants"],
  ["owner", "By you"],
];

/**
 * Every action the Librarian, the Publicist or a connected assistant took, and every page the
 * owner shared with the admin, each with its reason and one-tap undo.
 */
export function ActivityPage({ api }: { api: Api }) {
  return (
    <div className="activity-page">
      <PageHeader title="Activity" />
      <ActivityLog api={api} />
    </div>
  );
}

/**
 * One change: what was done, when and by whom with the reason, and Undo. `folded` is a change
 * shown under its row of several: its Undo is named with its time, since its line may be the
 * same as its neighbours'.
 */
function ActivityRow({
  activity,
  onUndo,
  final,
  folded = false,
  inAnswer = false,
}: {
  activity: Activity;
  onUndo: (id: string) => Promise<void>;
  /** The changes that can no longer be undone. */
  final: ReadonlySet<string>;
  folded?: boolean;
  /** Under the answer it was made for, which says when and by whom: the row says only why. */
  inAnswer?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <li className={activity.undoneAt ? "activity-row undone" : "activity-row"}>
      <div className="grow">
        <ActivitySummary activity={activity} summary={activity.summary} />
        <small className="meta">
          {inAnswer ? null : (
            <>
              {/* Under its day's heading a change says its time of day (decision 824). */}
              <Time at={activity.createdAt} say="time" />
              {" · "}
              {actorOf(activity)}:{" "}
            </>
          )}
          {heard(activity.reason)}
        </small>
      </div>
      {activity.undoneAt ? (
        <small className="muted">Undone</small>
      ) : final.has(activity.id) ? (
        <small className="muted">Cannot be undone</small>
      ) : (
        <button
          type="button"
          className="small"
          disabled={busy}
          aria-busy={busy || undefined}
          aria-label={`Undo: ${heard(activity.summary)}${folded ? `, ${timeOfDay(activity.createdAt)}` : ""}`}
          onClick={async () => {
            setBusy(true);
            await onUndo(activity.id);
            setBusy(false);
          }}
        >
          Undo
        </button>
      )}
    </li>
  );
}

/**
 * Undo for a list of changes: `put` draws what one became. `final` holds those whose Undo was
 * refused for good, since nothing is left to bring back.
 */
function useUndo(api: Api, put: (id: string, change: (a: Activity) => Activity) => void) {
  const [final, setFinal] = useState<ReadonlySet<string>>(new Set());
  const undo = async (id: string) => {
    try {
      const undone = await api.undo(id);
      put(id, () => undone);
    } catch (error) {
      const { message } = error as Error;
      // Undone in another window or on the phone: the row says so, and nothing went wrong.
      if (message === UNDO_REFUSED.already) return put(id, (a) => ({ ...a, undoneAt: Date.now() }));
      if (message === UNDO_REFUSED.gone || message === UNDO_REFUSED.unsourced)
        setFinal((ids) => new Set([...ids, id]));
      sayFailure(error);
    }
  };
  return { undo, final };
}

/** Where what a change was made to is opened, by the kind of thing. */
const OPENED_AT: Record<string, string> = {
  item: "/items/",
  page: "/encyclopedia/",
  draft: "/desk/drafts/",
};

/**
 * What was changed, in one line, which leads to the thing itself while it is there to be opened
 * (#926): whether a change was right is judged on the thing.
 */
function ActivitySummary({ activity, summary }: { activity: Activity; summary: string }) {
  const place = activity.there ? OPENED_AT[activity.targetType] : undefined;
  return (
    <div className="activity-summary">
      {place ? (
        <a href={`${place}${encodeURIComponent(activity.targetId)}`}>{heard(summary)}</a>
      ) : (
        heard(summary)
      )}
    </div>
  );
}

/**
 * Several changes of one kind to one thing on one day, as one row (decision 824): what they have
 * in common, how many and between when, and each of them with its own reason and Undo when asked.
 */
function ActivityFold({
  group,
  onUndo,
  final,
}: {
  group: ActivityGroup;
  onUndo: (id: string) => Promise<void>;
  final: ReadonlySet<string>;
}) {
  const { changes } = group;
  const [newest, oldest] = [changes[0], changes.at(-1)];
  if (!newest || !oldest) return null;
  const actors = [...new Set(changes.map(actorOf))];
  const undone = changes.every((change) => change.undoneAt);
  return (
    <li className={undone ? "activity-row activity-fold undone" : "activity-row activity-fold"}>
      <div className="grow">
        <ActivitySummary activity={newest} summary={group.summary} />
        <small className="meta">
          {changes.length} times, {timeOfDay(oldest.createdAt)} to {timeOfDay(newest.createdAt)}
          {" · "}
          {actors.length === 1 ? actors[0] : `${actors.length} roles`}
        </small>
        <details>
          <summary>Show each of the {changes.length}</summary>
          <ul className="activity-rows" aria-label={`Each: ${heard(group.summary)}`}>
            {changes.map((change) => (
              <ActivityRow key={change.id} activity={change} onUndo={onUndo} final={final} folded />
            ))}
          </ul>
        </details>
      </div>
    </li>
  );
}

/**
 * The activity log: every change made for the owner, newest first, by day, each with Undo. It can
 * be read for one place or one role, which the API filters, so a change to an item is found
 * without paging past the Encyclopedia's upkeep (decision 824).
 */
function ActivityLog({ api }: { api: Api }) {
  const [activities, setActivities] = useState<Activity[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [about, setAbout] = useState<ActivityAbout | "">("");
  const [role, setRole] = useState<Activity["role"] | "">("");
  // The filters are offered once the log is known to hold something.
  const [any, setAny] = useState(false);
  const { failed: error, run } = useAction({ say: "here" });
  const pages = usePages();
  const load = useCallback(
    async (before?: string) => {
      const loading = pages.start(before);
      if (!loading) return;
      try {
        const only = { ...(about ? { about } : {}), ...(role ? { role } : {}) };
        const page = await api.activity(before, only);
        if (!loading.current()) return;
        setActivities((shown) =>
          before && shown ? appendNew(shown, page.activities) : page.activities,
        );
        setNext(page.next);
        if (page.activities.length) setAny(true);
      } finally {
        loading.done();
      }
    },
    [api, pages, about, role],
  );
  useEffect(() => {
    setActivities(null);
    void run(() => load());
  }, [run, load]);
  const { undo, final } = useUndo(api, (id, change) =>
    setActivities((shown) => shown?.map((a) => (a.id === id ? change(a) : a)) ?? null),
  );
  const days = useMemo(() => (activities ? activityDays(activities) : []), [activities]);
  const filtered = about !== "" || role !== "";
  return (
    <div className="activity-log">
      {any || filtered ? (
        <div className="activity-filters">
          <fieldset className="chip-row">
            <legend className="visually-hidden">Changes to</legend>
            {ABOUT_CHIPS.map(([value, label]) => (
              <button
                key={label}
                type="button"
                className="chip"
                aria-pressed={about === value}
                onClick={() => setAbout(value)}
              >
                {label}
              </button>
            ))}
          </fieldset>
          <select
            aria-label="By"
            value={role}
            onChange={(e) => setRole(e.target.value as Activity["role"] | "")}
          >
            {ROLES.map(([value, label]) => (
              <option key={label} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {activities !== null ? null : error ? (
        <Failure message={error} onRetry={() => void run(() => load())} />
      ) : (
        <Loading />
      )}
      {activities?.length === 0 && !filtered ? (
        <Empty>
          Everything the Librarian, the Publicist and connected assistants change appears here, with
          the reason, and any of it can be undone. So does a page you share with the admin. Nothing
          has been changed for you yet.
        </Empty>
      ) : null}
      {activities?.length === 0 && filtered ? (
        <p className="muted">
          No changes like that. Choose Everything, by everyone, to see them all.
        </p>
      ) : null}
      {days.map((day) => (
        <section key={day.key} className="activity-day" aria-label={day.label}>
          <h2 className="day-label">{day.label}</h2>
          <ul className="activity-rows" aria-label={`Changes, ${day.label}`}>
            {day.groups.map((group) =>
              group.changes.length === 1 && group.changes[0] ? (
                <ActivityRow
                  key={group.key}
                  activity={group.changes[0]}
                  onUndo={undo}
                  final={final}
                />
              ) : (
                <ActivityFold key={group.key} group={group} onUndo={undo} final={final} />
              ),
            )}
          </ul>
        </section>
      ))}
      {next ? (
        <button
          type="button"
          className="quiet-action"
          onClick={() => void load(next).catch(sayFailure)}
        >
          Show earlier changes
        </button>
      ) : null}
    </div>
  );
}
