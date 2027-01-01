/**
 * The Librarian's surfaces: Chat (one conversation, decisions 211 and 228), the Bulletin's board of
 * cards (decisions 212 and 229) and the activity log with undo. A card asked for in Chat is the
 * same record on the board and in the answer, so acting on it in one place shows in the other.
 */

import {
  type Activity,
  type ActivityAbout,
  type Card,
  type CardRef,
  type ChatMessage,
  type Citation,
  WEBMCP_AGENT_NAME,
} from "@library/schema";
import {
  type FormEvent,
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type ActivityGroup, activityDays } from "./activity-days";
import type { Api } from "./api";
import { ChatText } from "./ChatText";
import { cardsChanged } from "./events";
import { Empty, Failure, Loading, PageHeader } from "./Layout";
import { hostOf } from "./Library";
import { useCardsSeen } from "./seen";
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
  const [error, run] = useAction();
  const update = (next: Card) => {
    setShown(next);
    onChange?.(next);
    // A card that left the board is new no longer: the sidebar's count follows.
    cardsChanged();
  };
  const act = (key: string) =>
    run(async () => {
      const result = await api.actOnCard(shown.id, key);
      update(result.card);
      if (result.itemId) setNote(`/items/${encodeURIComponent(result.itemId)}`);
    });
  const dismiss = () => run(async () => update(await api.dismissCard(shown.id)));
  const onBoard = shown.state === "new" || shown.state === "seen";
  const lineActions = new Map(
    shown.actions.filter((a) => a.key.startsWith("undo:")).map((a) => [a.key.slice(5), a]),
  );
  const acquisition = shown.acquisition;
  const hidden = shown.kind === "recall" && onBoard && !revealed;
  const outcome = outcomeOf(shown);
  const informs = shown.actions.some((a) => a.key === "noted");
  return (
    <article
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
      <p className="prose">{shown.body}</p>
      {shown.lines.length ? (
        <ul className="card-lines" aria-label="Changes">
          {shown.lines.map((line) => {
            const undo = lineActions.get(line.activityId);
            return (
              <li key={line.activityId} className={line.undone ? "undone" : undefined}>
                <span>{line.summary}</span>
                {line.undone ? (
                  <small>Undone</small>
                ) : undo && onBoard ? (
                  <button
                    type="button"
                    className="small"
                    aria-label={`Undo: ${line.summary}`}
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
            <button type="button" className="primary small" onClick={() => setRevealed(true)}>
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
                onClick={() => void act(a.key)}
              >
                {a.label}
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
                <button type="button" className="quiet-action" onClick={() => void dismiss()}>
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
    </article>
  );
}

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
  const [error, run] = useAction();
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
      ) : error ? (
        <p role="alert">{error}</p>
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
        <button type="button" onClick={() => void run(() => load(next))}>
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

function Message({
  message,
  api,
  onChange,
}: {
  message: ChatMessage;
  api: Api;
  onChange: (message: ChatMessage) => void;
}) {
  const [error, run] = useAction();
  const author =
    message.author === "owner"
      ? "You"
      : message.author === "librarian"
        ? "Librarian"
        : message.authorName === WEBMCP_AGENT_NAME
          ? `${WEBMCP_AGENT_NAME} (WebMCP)`
          : `${message.authorName ?? "An assistant"} (connected assistant)`;
  const save = () => run(async () => onChange((await api.saveAnswer(message.id)).message));
  const working = message.status === "pending" || message.status === "answering";
  const body = useRevealed(message.body, working);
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
          <ChatText className="prose chat-text" text={plain(body)} />
        </div>
      ) : null}
      {working ? (
        <p role="status" className="chat-working">
          <span className="chat-working-dot" aria-hidden="true" />
          {message.body ? "Writing…" : "Thinking…"}
        </p>
      ) : null}
      {message.status === "failed" && !message.body ? (
        <p role="alert">The Librarian could not answer. Try again.</p>
      ) : null}
      <CitationList citations={message.citations} />
      {message.outside ? (
        <aside className="chat-outside" aria-label="From outside the library">
          <strong>From outside the library</strong>
          <p className="prose">{message.outside}</p>
        </aside>
      ) : null}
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
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the words are taken once, as they arrive.
  useEffect(() => {
    if (!ask?.trim()) return;
    setDraft(ask.trim());
    input.current?.focus();
    onAsk?.();
  }, [ask]);
  // The field is as tall as what is written in it (#388), up to the height its rule allows, where
  // it scrolls: it was two lines with the browser's grip for dragging it taller.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the words change.
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    const grow = () => {
      field.style.height = "auto";
      // Where nothing is laid out (a test without a browser) the rule's own height stands.
      if (!field.scrollHeight) return;
      field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
    };
    grow();
    window.addEventListener("resize", grow);
    return () => window.removeEventListener("resize", grow);
  }, [draft]);
  const [busy, setBusy] = useState(false);
  const [error, run] = useAction();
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
  // Answers followed while the page is open; leaving it closes their streams (#275).
  const following = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    following.current = controller;
    return () => controller.abort();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt asks for the load again.
  useEffect(() => {
    void run(async () => {
      const history = await api.chat();
      setMessages(history.messages);
      // An answer still being written when the page opened is followed from where it is; one
      // that cannot be followed is read again with the conversation.
      for (const m of history.messages)
        if (m.status === "pending" || m.status === "answering")
          api.followAnswer(m.id, put, following.current?.signal).catch(() => {});
    });
  }, [api, run, put, attempt]);
  useEffect(() => {
    // Chat opened without a card is about no card (#275).
    if (!cardId) {
      setSubject(null);
      return;
    }
    void run(async () => {
      const card = (await api.bulletin()).cards.find((c) => c.id === cardId);
      setSubject(card ?? null);
    });
  }, [api, run, cardId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls when the conversation grows.
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end" });
  }, [messages?.length]);
  // While an answer is written, the page follows it, unless the owner scrolled up to read. The
  // effect depends on whether an answer is being written, not on each update to it, so where the
  // owner scrolled to is kept across updates (`atEnd`).
  const writing =
    messages?.some((m) => m.status === "pending" || m.status === "answering") ?? false;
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
  async function send(event: FormEvent) {
    event.preventDefault();
    const body = draft.trim();
    if (!body || sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      await run(async () => {
        const sent = await api.sendChat(body, subject?.id);
        setDraft("");
        setSubject(null);
        put(sent.message);
        put(sent.answer);
        await api.followAnswer(sent.answer.id, put, following.current?.signal).catch((error) => {
          if ((error as Error).name !== "AbortError") throw error;
        });
      });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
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
      ) : error ? (
        <p role="alert">{error}</p>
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
          return (
            <Fragment key={m.id}>
              {!before || dayHeading(before.createdAt) !== day ? (
                <li className="chat-day">
                  <h2 className="day-label">{day}</h2>
                </li>
              ) : null}
              <Message message={m} api={api} onChange={put} />
            </Fragment>
          );
        })}
      </ol>
      <div ref={end} className="chat-end" />
      <form className="chat-compose" onSubmit={send}>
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
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // The Enter that ends an input method's composition is not Send (#275). Safari sends
              // it after compositionend, with isComposing false but keyCode 229.
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                e.nativeEvent.keyCode !== 229
              ) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <button type="submit" className="primary" disabled={busy || !draft.trim()}>
            {busy ? "Sending…" : "Send"}
          </button>
        </div>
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
 * Loads of a paged list (#275): a fresh load makes every load before it stale, so a Board list
 * that comes after History was chosen is not shown; More does nothing while a More is loading.
 */
function usePages() {
  return useMemo(() => {
    let generation = 0;
    let more = false;
    return {
      start(before?: string) {
        if (before && more) return null;
        if (before) more = true;
        else {
          generation++;
          more = false;
        }
        const mine = generation;
        return {
          current: () => mine === generation,
          done: () => {
            if (before && mine === generation) more = false;
          },
        };
      },
    };
  }, []);
}

/** A later page added to a list, without what the list already shows. */
function appendNew<T extends { id: string }>(shown: T[], page: T[]): T[] {
  const ids = new Set(shown.map((x) => x.id));
  return [...shown, ...page.filter((x) => !ids.has(x.id))];
}

/**
 * One change: what was done, when and by whom with the reason, and Undo. `folded` is a change
 * shown under its row of several: its Undo is named with its time, since its line may be the
 * same as its neighbours'.
 */
function ActivityRow({
  activity,
  onUndo,
  folded = false,
}: {
  activity: Activity;
  onUndo: (id: string) => void;
  folded?: boolean;
}) {
  return (
    <li className={activity.undoneAt ? "activity-row undone" : "activity-row"}>
      <div className="grow">
        <div className="activity-summary">{activity.summary}</div>
        <small className="meta">
          {/* Under its day's heading a change says its time of day (decision 824). */}
          <Time at={activity.createdAt} say="time" />
          {" · "}
          {actorOf(activity)}: {activity.reason}
        </small>
      </div>
      {activity.undoneAt ? (
        <small className="muted">Undone</small>
      ) : (
        <button
          type="button"
          className="small"
          aria-label={`Undo: ${activity.summary}${folded ? `, ${timeOfDay(activity.createdAt)}` : ""}`}
          onClick={() => onUndo(activity.id)}
        >
          Undo
        </button>
      )}
    </li>
  );
}

/**
 * Several changes of one kind to one thing on one day, as one row (decision 824): what they have
 * in common, how many and between when, and each of them with its own reason and Undo when asked.
 */
function ActivityFold({ group, onUndo }: { group: ActivityGroup; onUndo: (id: string) => void }) {
  const { changes } = group;
  const [newest, oldest] = [changes[0], changes.at(-1)];
  if (!newest || !oldest) return null;
  const actors = [...new Set(changes.map(actorOf))];
  const undone = changes.every((change) => change.undoneAt);
  return (
    <li className={undone ? "activity-row activity-fold undone" : "activity-row activity-fold"}>
      <div className="grow">
        <div className="activity-summary">{group.summary}</div>
        <small className="meta">
          {changes.length} times, {timeOfDay(oldest.createdAt)} to {timeOfDay(newest.createdAt)}
          {" · "}
          {actors.length === 1 ? actors[0] : `${actors.length} roles`}
        </small>
        <details>
          <summary>Show each of the {changes.length}</summary>
          <ul className="activity-rows" aria-label={`Each: ${group.summary}`}>
            {changes.map((change) => (
              <ActivityRow key={change.id} activity={change} onUndo={onUndo} folded />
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
  const [error, run] = useAction();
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
  const undo = (id: string) =>
    run(async () => {
      const undone = await api.undo(id);
      setActivities((shown) => shown?.map((a) => (a.id === id ? undone : a)) ?? null);
    });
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
      {error ? (
        <Failure message={error} onRetry={() => void run(() => load())} />
      ) : activities === null ? (
        <Loading />
      ) : null}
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
                <ActivityRow key={group.key} activity={group.changes[0]} onUndo={undo} />
              ) : (
                <ActivityFold key={group.key} group={group} onUndo={undo} />
              ),
            )}
          </ul>
        </section>
      ))}
      {next ? (
        <button type="button" className="quiet-action" onClick={() => void run(() => load(next))}>
          Show earlier changes
        </button>
      ) : null}
    </div>
  );
}
