import { hearPlayer, ReaderView } from "@library/reader";
import type { Block, ContentOrigin, Enclosure, Entry, EntryContent, Source } from "@library/schema";
import { youtubeVideoId } from "@library/schema/urls";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Api, ApiError } from "./api";
import { useBarsAway } from "./bars";
import { Icon } from "./Icon";
import { hideRepeatedTitle } from "./ItemPage";
import { Failure, Loading, Menu } from "./Layout";
import { PlayerControls, YouTubePlayer } from "./Media";
import { Time } from "./when";

/** What the article pane does for the keyboard (`m`, `s`, `v`, `c`). */
export interface ArticleActions {
  toggleRead(): void;
  save(): void;
  openOriginal(): void;
  toggleOrigin(): void;
}

/**
 * The version an entry opens with (decision 432): the source's setting, or with `auto` the feed's
 * own version when it carries the whole piece. Mirrors `firstOrigin` in the API, so the reader
 * can show the feed's version while the page is being read.
 */
export function firstOrigin(setting: Source["content"] | undefined, kind: Entry["contentKind"]) {
  if (setting === "feed" || setting === "page") return setting;
  return kind === "full" ? "feed" : "page";
}

function youtubeId(url: string): string | null {
  try {
    return youtubeVideoId(new URL(url));
  } catch {
    return null;
  }
}

/** Audio and video files get a player; anything else is a link. */
function enclosureKind(enclosure: Enclosure): "audio" | "video" | "file" {
  const type = enclosure.type ?? "";
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("video/")) return "video";
  if (/\.(mp3|m4a|ogg|opus|aac|wav)(\?|$)/i.test(enclosure.url)) return "audio";
  if (/\.(mp4|m4v|webm|mov)(\?|$)/i.test(enclosure.url)) return "video";
  return "file";
}

/** The enclosures that get a player above the text: three at most. */
function playable(enclosures: Enclosure[]): Enclosure[] {
  return enclosures.filter((e) => enclosureKind(e) !== "file").slice(0, 3);
}

/**
 * The entry's text without the players that stand above it: a podcast's feed often carries its
 * episode twice, as an enclosure and as a player in the text, and a video's entry its own video.
 */
export function withoutShown(
  blocks: Block[],
  enclosures: Enclosure[],
  entryUrl: string | null,
): Block[] {
  // Without the query, which sites add to count plays.
  const file = (url: string) => url.replace(/[?#].*$/, "");
  const shown = new Set(playable(enclosures).map((e) => file(e.url)));
  const video = entryUrl ? youtubeId(entryUrl) : null;
  return blocks.filter(
    (block) =>
      !(block.type === "audio" || block.type === "video") ||
      !(shown.has(file(block.src)) || (video !== null && youtubeId(block.src) === video)),
  );
}

function fileName(url: string): string {
  try {
    const path = new URL(url).pathname;
    return decodeURIComponent(path.slice(path.lastIndexOf("/") + 1)) || url;
  } catch {
    return url;
  }
}

/**
 * The width under which the article's toolbar does not fit on one row at touch sizes, by what it
 * opens with: Save (511 pixels measured), or "Saved" and where the item is (618). Under it the
 * toolbar keeps Save or "Saved", previous and next, and the rest moves behind More (decision 790).
 * The article is as wide as the reader's measure on an upright tablet (decision 834), which is
 * between the two at the default text size.
 */
export const BAR_NEEDS = { save: 540, saved: 630 };

/** One step along the list: a link to the entry before or after, or its place where there is none. */
function Step({
  href,
  name,
  keys,
  icon,
}: {
  href: string | null;
  name: string;
  keys: string;
  icon: "up" | "down";
}) {
  return href ? (
    <a className="icon-button" href={href} title={name} aria-keyshortcuts={keys}>
      <Icon name={icon} size={18} />
      <span className="visually-hidden">{name}</span>
    </a>
  ) : (
    <button type="button" className="icon-button" disabled aria-label={name}>
      <Icon name={icon} size={18} />
    </button>
  );
}

/**
 * The open entry (decision 454): its source, title, author and date, then the content as blocks
 * drawn by the item reader's view, read-only. The toolbar saves it, marks it read or unread,
 * switches between the feed's version and the page's, and opens the original.
 */
export function PeriodicalsArticle({
  api,
  entryId,
  entry,
  source,
  sourcesKnown = true,
  listHref,
  prevHref,
  nextHref,
  actions,
  onEntry,
  onePane = false,
  navigate,
  entryError = null,
  onRetryEntry,
}: {
  api: Api;
  entryId: string;
  /** The entry, once known (from the list or fetched on its own). */
  entry: Entry | null;
  /** Why the entry could not be fetched on its own: "gone" when the API does not know it. */
  entryError?: string | null;
  onRetryEntry?: () => void;
  source: Source | undefined;
  /**
   * The sources have answered (or failed): until then the source's content setting is unknown,
   * and loading would guess it (and could read the page of a source set to `feed`).
   */
  sourcesKnown?: boolean;
  /** Back to the list, on a phone. */
  listHref: string;
  prevHref: string | null;
  nextHref: string | null;
  actions: RefObject<ArticleActions | null>;
  /** The entry changed (read state, saved): the list follows. */
  onEntry: (entry: Entry) => void;
  /** The article is the only pane shown (a phone, an upright tablet): the page scrolls, not it. */
  onePane?: boolean;
  navigate: (href: string) => void;
}) {
  // Where the article is its own screen and the page scrolls, the phone's bars step away.
  useBarsAway(onePane);
  const [content, setContent] = useState<EntryContent | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  /** The page version is being fetched while the feed's version is shown. */
  const [fetchingPage, setFetchingPage] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selected, setSelected] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLElement>(null);
  const [room, setRoom] = useState<number | null>(null);
  // Measured before the first paint, so the toolbar never shows on two rows and then folds.
  useLayoutEffect(() => {
    const element = pane.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = () => setRoom(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // The entry on screen now: a switch between Feed and Full page that
  // answers after the owner moved on must not replace the next article.
  const openEntry = useRef(entryId);
  openEntry.current = entryId;
  // Both versions of the open entry, once fetched, so Feed and Full page switch without a request.
  const versions = useRef(new Map<string, EntryContent>());
  const keep = useCallback((c: EntryContent) => {
    versions.current.set(`${c.entryId}:${c.origin}`, c);
    return c;
  }, []);

  const setting = source?.content;
  const kind = entry?.contentKind;
  const known = entry !== null && entry.id === entryId;
  // Loads the version the entry opens with. When that is the page, the feed's version is shown
  // first and replaced once the page has been read (it is fetched in the request, decision 450).
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt is Try again.
  useEffect(() => {
    if (!known || !kind || !sourcesKnown) return;
    let live = true;
    let pageDone = false;
    versions.current.clear();
    setContent(null);
    setLoadError(null);
    setExpired(false);
    setActionError(null);
    setSelected(false);
    const failed = (error: unknown) => {
      if (!live) return;
      if (error instanceof ApiError && error.status === 410) setExpired(true);
      else setLoadError((error as Error).message);
    };
    if (firstOrigin(setting, kind) === "page") {
      setFetchingPage(true);
      // The feed's version is only a stand-in while the page is read: if it fails, the page
      // request decides what is shown (it reports its own failure, expiry included).
      api.entryContent(entryId, "feed").then(
        (feed) => {
          if (!live) return;
          keep(feed);
          if (!pageDone) setContent(feed);
        },
        () => {},
      );
      api
        .entryContent(entryId, "auto")
        .then((page) => {
          pageDone = true;
          if (live) setContent(keep(page));
        }, failed)
        .finally(() => live && setFetchingPage(false));
    } else {
      setFetchingPage(false);
      api.entryContent(entryId, "auto").then((c) => live && setContent(keep(c)), failed);
    }
    return () => {
      live = false;
    };
  }, [api, entryId, known, kind, setting, sourcesKnown, attempt, keep]);

  // The content is drawn by the item reader's view; links open in a new tab.
  useEffect(() => {
    const element = root.current;
    if (!element || !content) return;
    const view = new ReaderView(
      element,
      withoutShown(content.blocks, content.enclosures, entry?.url ?? null),
    );
    hideRepeatedTitle(element, entry?.title ?? null);
    for (const link of Array.from(element.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }
    return () => view.destroy();
  }, [content, entry?.title, entry?.url]);

  // A new entry starts at the top of the pane (or of the page, where it is the only pane).
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the entry changes.
  useEffect(() => {
    pane.current?.scrollTo?.({ top: 0 });
    if (onePane) window.scrollTo?.({ top: 0 });
  }, [entryId]);

  // Selecting text offers "Save to highlight": entries cannot be highlighted (decision 441).
  useEffect(() => {
    const onSelection = () => {
      const selection = document.getSelection();
      const element = root.current;
      setSelected(
        !!selection &&
          !selection.isCollapsed &&
          !!element &&
          selection.rangeCount > 0 &&
          element.contains(selection.getRangeAt(0).commonAncestorContainer),
      );
    };
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  }, []);

  const act = useCallback(async (action: () => Promise<unknown>) => {
    try {
      setActionError(null);
      await action();
    } catch (error) {
      setActionError((error as Error).message);
    }
  }, []);

  const read = entry?.readAt != null;
  const toggleRead = useCallback(() => {
    if (!entry) return;
    void act(async () => onEntry(await api.markEntryRead(entry.id, !read)));
  }, [act, api, entry, onEntry, read]);
  const save = useCallback(async () => {
    if (!entry) return null;
    if (entry.state === "saved" && entry.itemId) return entry.itemId;
    const saved = await api.saveEntry(entry.id);
    onEntry(saved.entry);
    window.dispatchEvent(new Event("library:saved"));
    return saved.itemId;
  }, [api, entry, onEntry]);
  const openOriginal = useCallback(() => {
    if (entry) window.open(entry.url, "_blank", "noopener,noreferrer");
  }, [entry]);
  const showOrigin = useCallback(
    (origin: ContentOrigin) => {
      if (!content || content.origin === origin) return;
      const kept = versions.current.get(`${entryId}:${origin}`);
      if (kept) return setContent(kept);
      if (origin === "page") setFetchingPage(true);
      void act(async () => {
        try {
          const next = await api.entryContent(entryId, origin);
          if (openEntry.current === entryId) setContent(keep(next));
        } catch (error) {
          if (openEntry.current === entryId) throw error;
        } finally {
          if (openEntry.current === entryId) setFetchingPage(false);
        }
      });
    },
    [act, api, content, entryId, keep],
  );
  const canFeed = content?.origin === "page" && content.feed;
  const canPage = content?.origin === "feed" && content.page !== "failed";
  const toggleOrigin = useCallback(() => {
    if (canFeed) showOrigin("feed");
    else if (canPage) showOrigin("page");
  }, [canFeed, canPage, showOrigin]);

  actions.current = {
    toggleRead,
    save: () => void act(save),
    openOriginal,
    toggleOrigin,
  };

  const video = entry ? youtubeId(entry.url) : null;
  // The player already shows the video that a video feed also names as an enclosure.
  const enclosures = (content?.enclosures ?? []).filter(
    (e) => !(video && /^https?:\/\/(?:[\w-]+\.)?(?:youtube\.com|youtu\.be)\//.test(e.url)),
  );
  /** The saved entry's place in the library. */
  const saved =
    entry?.state === "saved" && entry.itemId ? `/items/${encodeURIComponent(entry.itemId)}` : null;
  const compact = room !== null && room < (saved ? BAR_NEEDS.saved : BAR_NEEDS.save);
  const sourceName = source?.title ?? entry?.sourceTitle ?? source?.address ?? "";
  const pageFailed = content?.pageError ?? null;

  return (
    <article ref={pane} className="feed-article" aria-label="Entry">
      <nav className="reader-bar feed-bar" aria-label="Entry">
        <a className="icon-button feed-back" href={listHref} aria-label="Back to the list">
          <Icon name="back" size={18} />
        </a>
        {entry && compact ? (
          <>
            {saved ? (
              <small data-testid="entry-saved" className="entry-saved">
                Saved
              </small>
            ) : (
              <button type="button" className="small primary" onClick={() => void act(save)}>
                Save
              </button>
            )}
            <span className="grow" />
          </>
        ) : entry ? (
          <>
            {saved ? (
              <small data-testid="entry-saved" className="entry-saved">
                Saved · <a href={saved}>Open in the library</a>
              </small>
            ) : (
              <button type="button" className="small primary" onClick={() => void act(save)}>
                Save
              </button>
            )}
            <button type="button" className="small" onClick={toggleRead}>
              {read ? "Mark as unread" : "Mark as read"}
            </button>
            {content && (content.feed || content.page !== "failed") ? (
              // biome-ignore lint/a11y/useSemanticElements: a pair of toggle buttons, not a form.
              <span className="segmented" role="group" aria-label="Version">
                <button
                  type="button"
                  className="small"
                  aria-pressed={content.origin === "feed"}
                  disabled={!content.feed && content.origin !== "feed"}
                  onClick={() => showOrigin("feed")}
                >
                  Feed
                </button>
                <button
                  type="button"
                  className="small"
                  aria-pressed={content.origin === "page"}
                  disabled={content.page === "failed" && content.origin !== "page"}
                  onClick={() => showOrigin("page")}
                >
                  Full page
                </button>
              </span>
            ) : null}
            <span className="grow" />
            <a
              className="icon-button"
              href={entry.url}
              target="_blank"
              rel="noopener noreferrer"
              title="Open original"
            >
              <Icon name="external" size={18} />
              <span className="visually-hidden">Open original</span>
            </a>
          </>
        ) : (
          <span className="grow" />
        )}
        {/* Previous and next stand together and keep their places (decision 901): at an end of
            the list the one with nowhere to go is drawn and not offered, so a press where next
            was a moment ago never lands on previous. */}
        {prevHref || nextHref ? (
          <>
            <Step href={prevHref} name="Previous entry" keys="k" icon="up" />
            <Step href={nextHref} name="Next entry" keys="j" icon="down" />
          </>
        ) : null}
        {/* On a phone the toolbar is one row: what is used less is behind More (decision 790). */}
        {entry && compact ? (
          <Menu label="More for this entry">
            <button type="button" onClick={toggleRead}>
              {read ? "Mark as unread" : "Mark as read"}
            </button>
            {canPage ? (
              <button type="button" onClick={() => showOrigin("page")}>
                Show the full page
              </button>
            ) : null}
            {canFeed ? (
              <button type="button" onClick={() => showOrigin("feed")}>
                Show the feed's version
              </button>
            ) : null}
            {saved ? <a href={saved}>Open in the library</a> : null}
            <a href={entry.url} target="_blank" rel="noopener noreferrer">
              Open original
            </a>
          </Menu>
        ) : null}
      </nav>
      {actionError ? <p role="alert">{actionError}</p> : null}
      {expired ? (
        // Nothing went wrong: an entry leaves after its 30 days. Said calmly, as a thing that is
        // no longer here (decision 906), not in the red of a fault.
        <div className="failure calm" role="status">
          <p>
            <strong>This entry has expired.</strong> Entries leave Periodicals 30 days after they
            arrive unless you save them.
          </p>
          {entry ? (
            <a className="button" href={entry.url} target="_blank" rel="noopener noreferrer">
              Open original
            </a>
          ) : null}
        </div>
      ) : loadError ? (
        <Failure message={loadError} onRetry={() => setAttempt((n) => n + 1)} />
      ) : !entry && entryError === "gone" ? (
        <div className="failure calm">
          <p role="status">
            This entry is not in Periodicals: it was removed, or the link is wrong.
          </p>
          <a className="button" href={listHref}>
            Back to the list
          </a>
        </div>
      ) : !entry && entryError ? (
        <Failure message={entryError} {...(onRetryEntry ? { onRetry: onRetryEntry } : {})} />
      ) : !entry ? (
        <Loading rows={8} label="Loading the entry…" />
      ) : (
        <>
          <header className="feed-article-header">
            <p className="meta-line">
              <SourceIcon url={source?.iconUrl ?? null} name={sourceName} />
              <span>{sourceName}</span>
            </p>
            <h1>
              <a href={entry.url} target="_blank" rel="noopener noreferrer">
                {entry.title ?? entry.url}
              </a>
            </h1>
            <p className="meta-line">
              {entry.author !== sourceName && entry.author ? entry.author : null}
              {entry.author !== sourceName && entry.author && entry.publishedAt !== null
                ? " · "
                : null}
              {/* The day the article was published dates what it says: with its year, also
                  this year (decision 831). Its age is on its row in the list. */}
              {entry.publishedAt !== null ? <Time at={entry.publishedAt} say="dated" /> : null}
            </p>
          </header>
          {video ? (
            <div className="feed-media">
              <VideoFrame videoId={video} />
            </div>
          ) : null}
          {enclosures.length ? (
            <Enclosures
              enclosures={enclosures}
              about={{ title: entry.title ?? entry.url, artist: sourceName }}
            />
          ) : null}
          {fetchingPage ? (
            <p className="muted feed-note" role="status">
              Reading the full page…
            </p>
          ) : null}
          {pageFailed && content?.origin === "feed" ? (
            // The site kept its page to itself; the feed's own text follows. A thing that is
            // away, said calmly (decision 906).
            <div className="feed-note failure calm" role="status">
              <p>
                <strong>The full page could not be read.</strong> {pageFailed}
              </p>
              <a
                className="button small"
                href={entry.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open original
              </a>
            </div>
          ) : null}
          {content === null ? <Loading rows={8} label="Loading the article…" /> : null}
          {content && content.blocks.length === 0 ? (
            <p className="muted">
              The feed sends nothing to read for this entry.{" "}
              <a href={entry.url} target="_blank" rel="noopener noreferrer">
                Open original
              </a>
            </p>
          ) : null}
          <div ref={root} data-testid="reader" className="feed-reader" />
          {selected ? (
            <div className="feed-selection" role="status">
              <span>Entries cannot be highlighted. Save it to highlight in the library.</span>
              <button
                type="button"
                className="small primary"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() =>
                  void act(async () => {
                    const itemId = await save();
                    if (itemId) navigate(`/items/${encodeURIComponent(itemId)}`);
                  })
                }
              >
                Save to highlight
              </button>
            </div>
          ) : null}
        </>
      )}
    </article>
  );
}

function VideoFrame({ videoId }: { videoId: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  // Its player says when it plays, so what plays in the text is paused.
  useEffect(() => {
    if (frame.current) return hearPlayer(frame.current);
  }, []);
  return <YouTubePlayer videoId={videoId} frameRef={frame} startAt={null} />;
}

/**
 * An episode or a video in an entry plays with the app's moves under the browser's control, as it
 * does once saved: Back 15, On 30, the speed and the lock screen's controls (decision 915). It
 * keeps no place; saving the entry does.
 */
function EnclosurePlayer({
  enclosure,
  about,
}: {
  enclosure: Enclosure;
  about: { title: string; artist: string };
}) {
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  return (
    <div>
      {enclosureKind(enclosure) === "audio" ? (
        // biome-ignore lint/a11y/useMediaCaption: a feed's audio comes without captions.
        <audio
          ref={mediaRef as RefObject<HTMLAudioElement>}
          controls
          preload="none"
          src={enclosure.url}
          aria-label="Audio player"
        />
      ) : (
        // biome-ignore lint/a11y/useMediaCaption: a feed's video comes without captions.
        <video
          ref={mediaRef as RefObject<HTMLVideoElement>}
          controls
          preload="none"
          src={enclosure.url}
          aria-label="Video player"
        />
      )}
      <PlayerControls mediaRef={mediaRef} about={about} />
    </div>
  );
}

function Enclosures({
  enclosures,
  about,
}: {
  enclosures: Enclosure[];
  about: { title: string; artist: string };
}) {
  const players = playable(enclosures);
  const files = enclosures.filter((e) => enclosureKind(e) === "file");
  return (
    <div className="feed-media">
      {players.map((enclosure) => (
        <EnclosurePlayer key={enclosure.url} enclosure={enclosure} about={about} />
      ))}
      {files.length ? (
        <ul className="feed-files" aria-label="Attachments">
          {files.map((file) => (
            <li key={file.url}>
              <a href={file.url} target="_blank" rel="noopener noreferrer">
                {fileName(file.url)}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** A source's icon, or its first letter when it has none or the image does not load. */
export function SourceIcon({ url, name }: { url: string | null; name: string }) {
  const [broken, setBroken] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new address gets a new try.
  useEffect(() => setBroken(false), [url]);
  if (url && !broken) {
    return (
      <img
        className="source-icon"
        src={url}
        alt=""
        width={16}
        height={16}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
      />
    );
  }
  return (
    <span className="source-icon letter" aria-hidden="true">
      {(name.trim()[0] ?? "·").toUpperCase()}
    </span>
  );
}
