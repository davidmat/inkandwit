import { heard, spoken } from "@library/i18n";
import {
  contentText,
  isLong,
  type LongRecording,
  languageTag,
  type MediaTime,
  type PageRenderer,
  PdfView,
  ReaderView,
  type Selector,
  wordsToRead,
} from "@library/reader";
import "@library/reader/lazy";
import "@library/reader/text.css";
import {
  type Highlight,
  type Item,
  type ItemContent,
  type MediaPlace,
  type Note,
  withPlace,
} from "@library/schema";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Status } from "./announce";
import type { Api } from "./api";
import { useBarsAway } from "./bars";
import { Contents } from "./Contents";
import { useCaptures } from "./captures";
import { keepInSight, useDetails } from "./details-panel";
import { EndOfItem } from "./EndOfItem";
import { libraryChanged } from "./events";
import { Icon } from "./Icon";
import { ItemDetails } from "./ItemDetails";
import { ItemFailed } from "./ItemFailed";
import { ItemMarks, type MarkActions } from "./ItemMarks";
import { Failure, Loading } from "./Layout";
import { hostOf, libraryPlace, movedNotice, movesFor, SHELF_LABEL } from "./Library";
import { type Passage, standsAt, useLinkedPassage, videoInText } from "./linked-passage";
import { type MediaHandle, MediaPanel, RecordingMoves } from "./Media";
import { useNeighbours } from "./neighbours";
import { notify } from "./notify";
import { type PdfOpener, pagesOf, pdfRenderer } from "./PdfView";
import { stepBack } from "./place";
import { ReaderMenu } from "./ReaderMenu";
import {
  HighlightPanel,
  ImagePanel,
  LinkPanel,
  type LinkTarget,
  SelectionPanel,
} from "./ReaderPanels";
import { detailsAsSheet } from "./Reading";
import { ReadingPosition } from "./ReadingPosition";
import { AnsweredLine, ReportDialog, SharedLine, useItemReport } from "./ReportProblem";
import { useReaderKeys } from "./reader-keys";
import { leftAt, POSITION_SAVE_MS, usePlayedPlace, useReadingPlace } from "./reading-place";
import { useSelectionToHighlight } from "./selection";
import { useShownMarks } from "./shown-marks";
import { hideRepeatedTitle, offerLinks, offerWayBack } from "./text-body";
import { usePageTitle } from "./title";
import { useTranscripts } from "./transcripts";
import { useMedia } from "./use-media";
import { useSeenAgain } from "./visible";

export { leftAt, POSITION_SAVE_MS, PROGRESS_SAVE_MS } from "./reading-place";
export { TOUCH_SELECTION_SETTLE_MS } from "./selection";
export { CAPTURE_POLL_MS } from "./shown-marks";
export { hideRepeatedTitle } from "./text-body";

/** How often an item that is still being processed is checked again. */
export const PROCESSING_POLL_MS = 3000;

/** How far the owner got, in other words than Read and Unread, which say where it is kept. */
const PROGRESS_LABEL: Record<Exclude<Item["progress"], "unread">, string> = {
  in_progress: "In progress",
  finished: "Reached the end",
};

/**
 * The reading view of one item, with its highlights and notes: a PDF's own pages, a video's player
 * above its transcript. `renderPdf` draws the pages (replaced in tests, which have no canvas).
 */
export function ItemPage({
  api,
  itemId,
  renderPdf = pdfRenderer,
  startAt = null,
  passage = null,
  navigate = (to) => window.location.assign(to),
}: {
  api: Api;
  itemId: string;
  renderPdf?: PdfOpener;
  /** Opens a video or audio item's player at this second (`?t=`, a video moment's link). */
  startAt?: number | null;
  /** The highlight or the note the link names (`#highlight-<id>`, `#note-<id>`). */
  passage?: Passage | null;
  /** Goes to a page inside the app without reloading it (the router's navigate). */
  navigate?: (to: string) => void;
}) {
  const [item, setItem] = useState<Item | null>(null);
  usePageTitle(item ? (item.title ?? item.site ?? hostOf(item.url)) : null);
  useBarsAway();
  const [deleted, setDeleted] = useState(false);
  // The item on the page, and none once the page was left: an Undo pressed in a notice after
  // that, or for an item opened before this one, changes nothing here.
  const showing = useRef<string | null>(null);
  useEffect(() => {
    showing.current = itemId;
    return () => {
      showing.current = null;
    };
  }, [itemId]);
  const [content, setContent] = useState<ItemContent | null>(null);
  /** The content as it was last drawn: a transcript that arrives joins it without a new draw. */
  const [drawn, setDrawn] = useState<ItemContent | null>(null);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  /** The highlight just made with "Highlight and add note": its note field opens at once. */
  const [noteFirst, setNoteFirst] = useState<string | null>(null);
  /** A link in the content the owner clicked: add it to the Library, or open it (decision 362). */
  const [linkTarget, setLinkTarget] = useState<LinkTarget | null>(null);
  // What the bar has no room for is under More (#385): on a phone a PDF's region capture, and on
  // the narrowest phones every move but the first. At 320 pixels the bar ran 31 past the window,
  // and a PDF's bar 50 past it on any phone.
  const phone = useMedia("(max-width: 800px)");
  // Other languages have longer words, and there it happens on every phone. An `em` here is the
  // browser's own (389 px at the usual text size), so larger text folds the bar too (decision 1653).
  const tight = useMedia(spoken() === "en" ? "(max-width: 24.3125em)" : "(max-width: 32.5em)");
  const { detailsOpen, setDetailsOpen, showDetails, detailsButton, railRef } = useDetails();
  const articleRef = useRef<HTMLDivElement>(null);
  const loaded = item !== null;
  const isMedia = item?.type === "video" || item?.type === "audio";
  // The place in the text. Video and audio keep where their own player is instead.
  const { viewRef, take, giveBack, openAt } = useReadingPlace({
    api,
    itemId,
    article: articleRef,
    on: loaded && content !== null && !isMedia,
    onSaved: setItem,
  });
  const mediaRef = useRef<MediaHandle | null>(null);
  // The latest highlights, for handlers that are set up once for a drawn text.
  const highlightsRef = useRef<Highlight[]>([]);
  highlightsRef.current = highlights;
  /** Plays what a highlight was said or seen in: a player in the text, or the item's own. */
  const playFrom = useCallback(
    (id: string, seconds: number) => {
      const view = viewRef.current;
      const video = videoInText(highlightsRef.current.find((h) => h.id === id));
      if (video) {
        // Where the details are a sheet over the text, what plays would be behind them.
        if (detailsAsSheet()) showDetails(false);
        if (!(view instanceof ReaderView && view.playAt(video, seconds)))
          notify({ name: "reader-failed", text: "That video is no longer in the text." });
        return;
      }
      if (view instanceof ReaderView && view.playFrom(id, seconds)) return;
      mediaRef.current?.seek(seconds);
    },
    [showDetails, viewRef],
  );
  // A link to a moment of a video in the text is that video's time, not the item's own player's.
  // Known from the first draw, and still when the moment is deleted while the page is open.
  const inText = useRef(new Set<string>());
  for (const h of highlights) if (videoInText(h)) inText.current.add(h.id);
  // Where the item's own player was left, as the item said when the page opened (#533): read
  // once, since every save of the place while it plays comes back as a new item.
  const left = useRef<number | null | undefined>(undefined);
  const ownStart =
    passage && inText.current.has(passage.id) ? null : (startAt ?? left.current ?? null);

  /** The item, or its text, could not be loaded: said where the text would be, with Try again. */
  const failLoad = useCallback((e: unknown) => setError((e as Error).message), []);
  /**
   * Something asked for on the page did not work. It is said where notices are (decision 827),
   * in sight wherever the page is scrolled to: a line above the title was out of sight for
   * anybody who was reading (decision 907).
   */
  const fail = useCallback(
    (e: unknown) => notify({ name: "reader-failed", text: (e as Error).message, stays: true }),
    [],
  );
  const sharing = useItemReport(api, itemId, fail);
  /** Bumped by Try again when the item could not be loaded at all. */
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt asks for the load again.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    left.current = undefined;
    // An item opened while it is still being processed is checked again until it is ready or
    // has failed, then its content is loaded.
    // The content is asked for at once, beside the item: most items opened are ready, and
    // waiting for the item first left the page blank for a round trip (acceptance round 1).
    const early = api.getContent(itemId).catch(() => null);
    const showWhenReady = async (loaded: Item, first = false) => {
      if (cancelled) return;
      if (left.current === undefined) left.current = leftAt(loaded);
      setItem(loaded);
      places.current = loaded.mediaPlaces;
      if (loaded.status === "ready") {
        const body = (first ? await early : null) ?? (await api.getContent(itemId));
        if (!cancelled) {
          setContent(body);
          setDrawn(body);
        }
      } else if (loaded.status !== "failed") {
        timer = setTimeout(
          () => void api.getItem(itemId).then(showWhenReady).catch(failLoad),
          PROCESSING_POLL_MS,
        );
      }
    };
    // Opening counts as a touch, and brings an archived item the Librarian resurfaced back to
    // Reading; the answer carries the shelf it is on now.
    const opening = api.opened(itemId).catch(() => null);
    Promise.all([api.getItem(itemId), api.listHighlights(itemId), opening])
      .then(async ([loaded, annotations, opened]) => {
        if (cancelled) return;
        setHighlights(annotations.highlights);
        setNotes(annotations.notes);
        await showWhenReady(
          opened ? { ...loaded, shelf: opened.shelf, resurfaced: opened.resurfaced } : loaded,
          true,
        );
      })
      .catch(failLoad);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, itemId, failLoad, attempt]);

  // A page that could not be read may have been sent from another tab meanwhile, by the extension.
  useSeenAgain(item?.status === "failed", setAttempt);

  /** The long recordings in the text, which have the app's moves (decision 1056). */
  const [recordings, setRecordings] = useState<LongRecording[]>([]);
  // Where the long players in the text start (decision 1055): as the item had it when it was
  // opened, then as it is saved from here.
  const places = useRef<MediaPlace[]>([]);
  const placeSaved = useRef(new Map<string, number>());
  const onMediaTime = useCallback(
    ({ src, at, duration, state }: MediaTime) => {
      if (state === "moved" || duration === null || !isLong(duration)) return;
      // Played to its end it starts over; in its first second there is nothing to keep yet.
      const place = at >= duration - 1 ? 0 : at;
      if (place !== 0 && place < 1) return;
      const now = Date.now();
      // At the pace of the item's own player, and at once where it is stopped.
      if (state === "playing" && now - (placeSaved.current.get(src) ?? 0) < POSITION_SAVE_MS)
        return;
      placeSaved.current.set(src, now);
      places.current = withPlace(places.current, { src, at: place });
      api.savePlace(itemId, { src, at: place, duration }).catch(() => {});
    },
    [api, itemId],
  );
  const onPosition = usePlayedPlace({
    api,
    itemId,
    from: loaded ? (left.current ?? 0) : null,
    onSaved: setItem,
  });
  const {
    imageTarget,
    setImageTarget,
    captureImage,
    capturingRegion,
    toggleRegionCapture,
    captureMoment,
    captureMomentOf,
  } = useCaptures({
    api,
    itemId,
    viewRef,
    mediaRef,
    onMade: (made, withNote) => {
      setHighlights((list) => [...list, made]);
      if (withNote) setActive(made.id);
    },
    fail,
  });

  // Render the content once, then restore the reading position.
  const restoreOffset = item?.readingOffset ?? null;
  const title = item?.title ?? null;
  const isPdf = item?.type === "pdf";
  const [viewReady, setViewReady] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: restore only when the content first renders
  useEffect(() => {
    const root = articleRef.current;
    if (!root || !drawn) return;
    // Clicking a highlight opens it; on a transcript it also plays the media from there.
    const onHighlightClick = (id: string) => {
      setActive(id);
      const time = highlightsRef.current.find((h) => h.id === id)?.time;
      if (time) playFrom(id, time.start);
    };
    const stopLinks = offerLinks(root, setLinkTarget);
    let view: ReaderView | PdfView | null = null;
    let cancelled = false;
    let renderer: PageRenderer | null = null;
    if (isPdf) {
      pagesOf(api, itemId, renderPdf)
        .then(([layout, render]) => {
          if (cancelled) {
            render.destroy?.();
            return;
          }
          renderer = render;
          view = new PdfView(root, layout, contentText(drawn.blocks), render, {
            onHighlightClick,
            letsGo: true,
          });
          take(view, passage ? null : restoreOffset);
          setViewReady((n) => n + 1);
        })
        .catch(failLoad);
    } else {
      view = new ReaderView(root, drawn.blocks, {
        onHighlightClick,
        // A picture that is pressed, or chosen with the keyboard, is offered for capture (decision 217).
        onImagePress: (element) =>
          setImageTarget({
            src: element.getAttribute("src") ?? element.src,
            alt: element.alt,
            element,
          }),
        onTimeClick: (seconds) => mediaRef.current?.seek(seconds),
        onGetTranscript: (src) => askTranscript.current(src),
        onCaptureMoment: (src, at) => captureMomentOf.current(src, at),
        placeOf: (src) => places.current.find((place) => place.src === src)?.at,
        onMediaTime,
        onRecordings: setRecordings,
        onMoved: offerWayBack,
      });
      hideRepeatedTitle(root, title);
      take(view, passage ? null : restoreOffset);
      setViewReady((n) => n + 1);
    }
    return () => {
      cancelled = true;
      giveBack();
      stopLinks();
      view?.destroy();
      renderer?.destroy?.();
      setRecordings([]);
    };
  }, [drawn, isPdf]);

  useShownMarks({
    api,
    itemId,
    item,
    article: articleRef,
    viewRef,
    drawn: viewReady,
    content,
    highlights,
    notes,
    setHighlights,
    setNotes,
  });

  // After the highlights are shown, so the passage a link names is marked when it is gone to.
  useLinkedPassage({
    passage,
    ready: viewReady,
    viewRef,
    text: () => contentText(drawn?.blocks ?? []),
    highlights,
    notes,
    openAt,
    restore: () => {
      if (restoreOffset) openAt(() => viewRef.current?.scrollToOffset(restoreOffset));
    },
    play: playFrom,
    open: setActive,
    openDetails: (row) => {
      setDetailsOpen(true);
      requestAnimationFrame(() => keepInSight(document.getElementById(row), railRef.current));
    },
  });
  const {
    selection,
    offered,
    byTouch,
    clear: clearSelection,
    again: readSelectionAgain,
  } = useSelectionToHighlight({
    article: articleRef,
    viewRef,
    highlights: highlightsRef,
    make: (selected) => highlightSelection(false, selected, true),
  });

  const lineWhenAway = useRef<HTMLSpanElement>(null);
  // How long the text is, for "12 min left" in the bar; counted once for a text. A transcript
  // folded under a player is not on the way to the end.
  const words = useMemo(() => (content ? wordsToRead(content.blocks) : 0), [content]);

  /**
   * Highlights the selection. `then` says what follows: nothing, the note field ("Highlight and
   * add note"), or the highlight's panel next to it (a highlight made by selecting, so the owner
   * can add a note or take it back at once).
   */
  async function highlightSelection(
    withNote: boolean,
    selected: Selector | null = selection,
    open = withNote,
  ) {
    if (!selected) return;
    try {
      const created = await api.createHighlight(itemId, {
        quote: selected.quote,
        prefix: selected.prefix,
        suffix: selected.suffix,
        ...(selected.position ? { position: selected.position } : {}),
      });
      setHighlights((list) =>
        [...list, created.highlight].sort(
          (a, b) => (a.position?.start ?? Infinity) - (b.position?.start ?? Infinity),
        ),
      );
      clearSelection();
      if (withNote) setNoteFirst(created.highlight.id);
      if (open) setActive(created.highlight.id);
    } catch (e) {
      fail(e);
    }
  }
  async function saveNote(
    targetType: Note["targetType"],
    targetId: string,
    existing: Note | null,
    body: string,
  ) {
    try {
      const saved = existing
        ? await api.editNote(existing.id, body)
        : await api.addNote({ targetType, targetId, body });
      setNotes((list) => [...list.filter((n) => n.id !== saved.id), saved]);
    } catch (e) {
      fail(e);
      // The note field stays open with what was typed (#274).
      throw e;
    }
  }

  async function removeNote(note: Note) {
    try {
      await api.deleteNote(note.id);
      setNotes((list) => list.filter((n) => n.id !== note.id));
    } catch (e) {
      fail(e);
    }
  }

  async function removeHighlight(id: string) {
    try {
      await api.deleteHighlight(id);
      setHighlights((list) => list.filter((h) => h.id !== id));
      setNotes((list) => list.filter((n) => !(n.targetType === "highlight" && n.targetId === id)));
      setActive(null);
    } catch (e) {
      fail(e);
    }
  }

  /**
   * Reads a failed item's page again. Saving its address again starts the capture again (decision
   * 466), and the page then waits for it as for any item that is still being read.
   */
  const [retrying, setRetrying] = useState(false);
  /**
   * The item the save answered with when it is not this one: the address is kept as another item
   * (an older copy of it, or one made because this one was deleted elsewhere), so nothing was read
   * again here, and the page says where the address is kept.
   */
  const [keptAs, setKeptAs] = useState<{ for: string; id: string } | null>(null);
  async function retry() {
    if (!item || retrying) return;
    setRetrying(true);
    setError(null);
    try {
      const saved = await api.save(item.url);
      if (saved.id === itemId) {
        setKeptAs(null);
        setItem({ ...item, status: saved.status, error: null });
        setAttempt((n) => n + 1);
      } else {
        setKeptAs({ for: itemId, id: saved.id });
        libraryChanged();
      }
    } catch (e) {
      fail(e);
    } finally {
      setRetrying(false);
    }
  }

  const markActions: MarkActions = { saveNote, removeNote, removeHighlight, play: playFrom };

  async function removeItem() {
    try {
      await api.deleteItem(itemId);
      libraryChanged();
      setDeleted(true);
    } catch (e) {
      fail(e);
    }
  }

  async function undoDelete() {
    try {
      await api.restoreItem(itemId);
      libraryChanged();
      setDeleted(false);
      reloadContent();
    } catch (e) {
      fail(e);
    }
  }

  const isReadingOrReference = (shelf: Item["shelf"]) =>
    shelf === "reading" || shelf === "reference";

  /**
   * Mark as read, Archive, Keep as reference or Back to Reading. The notice's Undo moves it back, also
   * when it is pressed after this page was left (decision 827).
   */
  async function moveTo(shelf: Item["shelf"]) {
    if (!item) return;
    const from = item.shelf;
    try {
      setItem(await api.moveToShelf(itemId, shelf));
      libraryChanged();
      notify({
        name: `moved:${itemId}`,
        text: movedNotice(shelf, item),
        action: {
          label: "Undo",
          run: async () => {
            const back = await api.moveToShelf(itemId, from);
            libraryChanged();
            if (showing.current === itemId) setItem(back);
          },
        },
      });
    } catch (e) {
      fail(e);
    }
  }

  const activeHighlight = highlights.find((h) => h.id === active) ?? null;

  /**
   * A transcript arrived: show it, with the item's new title and enrichment state. One that
   * belongs to a player in the text joins the page as it is, so what plays goes on.
   */
  const reloadContent = useCallback(
    () =>
      Promise.all([api.getItem(itemId), api.getContent(itemId), api.listHighlights(itemId)])
        .then(([loaded, body, annotations]) => {
          if (showing.current !== itemId) return;
          const view = viewRef.current;
          const inPlace =
            view instanceof ReaderView &&
            view.root === articleRef.current &&
            view.addTranscripts(body.blocks);
          setItem(loaded);
          setContent(body);
          setHighlights(annotations.highlights);
          if (!inPlace) setDrawn(body);
          // What is selected is at another place in the text now.
          else readSelectionAgain();
        })
        .catch(fail),
    [api, itemId, fail, viewRef, readSelectionAgain],
  );

  const askTranscript = useTranscripts({
    api,
    itemId,
    viewRef,
    drawn: viewReady,
    reload: reloadContent,
    fail,
  });
  /**
   * A highlight's place in the text or on its page. Where the details are a sheet over the text
   * they step aside first, or what they point at stays behind them.
   */
  const showMark = (id: string) => {
    if (detailsAsSheet()) showDetails(false);
    standsAt(
      viewRef.current,
      highlights.find((h) => h.id === id),
      true,
    )?.scrollIntoView({ block: "center" });
  };
  const placeOfHighlight = useCallback((h: Highlight) => standsAt(viewRef.current, h), [viewRef]);

  const neighbours = useNeighbours(api, item);
  const backRef = useRef<HTMLAnchorElement>(null);
  const goTo = (which: "next" | "previous") => {
    void neighbours.ask().then((found) => {
      const to = found?.[which];
      if (to && showing.current === itemId) navigate(`/items/${encodeURIComponent(to.id)}`);
    });
    return true;
  };
  /** Moves the item where its bar or its menu offers to. */
  const moveByKey = (to: Item["shelf"]) => {
    if (!item || deleted || item.status === "failed") return false;
    if (!movesFor(item.shelf).some((move) => move.to === to)) return false;
    void moveTo(to);
    return true;
  };
  const highlightByKey = (withNote: boolean) => {
    if (!selection) return false;
    void highlightSelection(withNote, selection, true);
    return true;
  };
  useReaderKeys({
    e: () => moveByKey("done"),
    a: () => moveByKey("stacks"),
    d: () => {
      if (item?.status !== "ready" || deleted) return false;
      showDetails(!detailsOpen);
      return true;
    },
    h: () => highlightByKey(false),
    H: () => highlightByKey(true),
    j: () => goTo("next"),
    k: () => goTo("previous"),
    u: () => {
      backRef.current?.click();
      return true;
    },
  });

  // The way back opens the bar in every state: while the item loads, and when it cannot be shown.
  // Back to the Library view the owner came from (Reference, All with its filters…).
  const back = (
    <a
      ref={backRef}
      className="icon-button"
      href={libraryPlace()}
      onClick={stepBack}
      aria-label="Back to the Library"
      aria-keyshortcuts="u"
    >
      <Icon name="back" size={18} />
    </a>
  );

  if (!item) {
    return (
      // The column of a page for reading from the first draw, so the bar does not move once
      // the item is here (decision 832).
      <article className="reader-page" data-details="closed">
        <nav className="reader-bar item-actions" aria-label="Item">
          {back}
        </nav>
        {error ? (
          <Failure
            message={error}
            onRetry={() => {
              setError(null);
              setAttempt((n) => n + 1);
            }}
          />
        ) : (
          <Loading rows={8} label="Loading the item…" />
        )}
      </article>
    );
  }

  const marks = (
    <ItemMarks
      api={api}
      item={item}
      highlights={highlights}
      notes={notes}
      onShow={showMark}
      actions={markActions}
    />
  );
  const heading = item.title ?? item.site ?? hostOf(item.url);
  const canOpenOriginal = !item.url.startsWith("upload:");
  // A page that could not be read is not marked as read or archived from here: what it offers is
  // to read it again, or to delete it (#375). Its row in the Library keeps the moves.
  const failed = item.status === "failed";
  const bar = failed
    ? []
    : movesFor(item.shelf)
        // Reading and Reference swap from the More menu.
        .filter((m) => !(isReadingOrReference(item.shelf) && isReadingOrReference(m.to)));
  // What is read aloud, and where its words break, follow the text's own language.
  const language = languageTag(item.language) ?? undefined;
  const canCapture = isPdf && item.status === "ready" && !deleted;
  // Where the reader is in the text, at any depth (decision 828). Video and audio have their
  // player's own line, and Reference is looked up, not read through (acceptance round 1).
  const showsPosition =
    item.status === "ready" &&
    !deleted &&
    !isMedia &&
    item.shelf !== "reference" &&
    content !== null;

  return (
    <article
      className="reader-page"
      // A video is watched before it is read: its page is wider than a column of text (decision 836).
      // So is a PDF: its page is a sheet of paper, with a column of its own on it (decision 1672).
      data-kind={item.type === "video" ? "video" : isPdf ? "pdf" : undefined}
      // An item with no text yet, or none at all, has no details to open: its page is the
      // column an article's is, so its bar and its title stand where a reader's do (decision 907).
      data-details={
        deleted ? undefined : item.status === "ready" && detailsOpen ? "open" : "closed"
      }
    >
      {/* The toolbar stays in reach while reading (milestone 15). */}
      <nav className="reader-bar item-actions" aria-label="Item">
        {back}
        {showsPosition ? (
          <ReadingPosition
            article={articleRef}
            words={words}
            drawn={viewReady}
            {...(isPdf ? { view: viewRef } : {})}
            also={lineWhenAway}
          />
        ) : (
          <span className="grow" />
        )}
        {deleted
          ? null
          : (tight ? bar.slice(0, 1) : bar).map((m) => (
              <button
                key={m.to}
                type="button"
                className={m.to === "done" ? "primary small" : "small"}
                aria-keyshortcuts={m.to === "done" ? "e" : m.to === "stacks" ? "a" : undefined}
                onClick={() => void moveTo(m.to)}
              >
                {m.label}
              </button>
            ))}
        {canCapture && !phone ? (
          <button
            type="button"
            className="small"
            aria-pressed={capturingRegion}
            onClick={toggleRegionCapture}
          >
            {capturingRegion ? "Cancel region capture" : "Capture a region"}
          </button>
        ) : null}
        {item.status === "ready" && !deleted ? (
          <button
            ref={detailsButton}
            type="button"
            className="small"
            aria-expanded={detailsOpen}
            aria-controls="item-rail"
            aria-keyshortcuts="d"
            onClick={() => showDetails(!detailsOpen)}
          >
            Details
          </button>
        ) : null}
        {deleted ? null : (
          <ReaderMenu
            item={item}
            moves={tight ? bar.slice(1) : []}
            region={
              canCapture && phone ? { on: capturingRegion, toggle: toggleRegionCapture } : null
            }
            shared={sharing.report !== null}
            onMove={(to) => void moveTo(to)}
            onReport={() => sharing.setReporting(true)}
            onStopSharing={() => void sharing.stop()}
            onDelete={() => void removeItem()}
            onFail={fail}
          />
        )}
      </nav>
      {/* A phone's bars step away while the page scrolls down, and the bar's line with them: this
          one is then drawn across the top of the window. Outside the bar, which moves. */}
      {showsPosition ? (
        <span className="reader-progress-away" aria-hidden="true">
          <span ref={lineWhenAway} />
        </span>
      ) : null}
      {deleted ? (
        <Status className="undo-notice">
          <span>Deleted “{item.title ?? item.url}”.</span>
          <button type="button" onClick={() => void undoDelete()}>
            Undo
          </button>
          <a href="/deleted">Deleted items</a>
        </Status>
      ) : (
        <div className={item.status === "ready" ? "reader-layout" : undefined}>
          <div className="reader-main">
            <header className="item-header">
              <h1 lang={item.title ? language : undefined} dir="auto">
                {heading}
              </h1>
              {/* Each fact is one piece that stays whole, and the dot between two of them is
                  drawn before the second, so no row of the line ends or begins with one (#385). */}
              <p className="meta-line">
                <span>
                  {canOpenOriginal ? (
                    <a href={item.url} rel="noopener noreferrer">
                      {item.site ?? hostOf(item.url)}
                    </a>
                  ) : (
                    "Uploaded file"
                  )}
                </span>{" "}
                {item.author ? <span className="meta-author">{item.author}</span> : null}{" "}
                <span data-testid="shelf">{SHELF_LABEL[item.shelf]}</span>{" "}
                {/* Reference is looked up, not read through: no progress (acceptance round 1).
                    Neither has a page that could not be read, and Read and
                    Unread say it already (decision 1183). */}
                {["reference", "done"].includes(item.shelf) ||
                item.progress === "unread" ||
                failed ? null : (
                  <span data-testid="progress">{PROGRESS_LABEL[item.progress]}</span>
                )}
              </p>
              {sharing.report ? (
                <SharedLine report={sharing.report} onStop={() => void sharing.stop()} />
              ) : null}
              {sharing.answered ? <AnsweredLine answered={sharing.answered} /> : null}
            </header>
            {item.status === "ready" && (item.type === "video" || item.type === "audio") && (
              <MediaPanel
                ref={mediaRef}
                api={api}
                item={item}
                onTranscript={reloadContent}
                onPosition={onPosition}
                startAt={ownStart}
                {...(item.type === "video" ? { onCaptureMoment: () => captureMoment() } : {})}
              />
            )}
            {item.status === "failed" ? (
              <ItemFailed
                item={item}
                retrying={retrying}
                keptAs={keptAs?.for === itemId ? keptAs.id : null}
                shared={sharing.report !== null}
                onRetry={() => void retry()}
                onReport={() => sharing.setReporting(true)}
                onDelete={() => void removeItem()}
              />
            ) : error ? (
              // The item is here and its text, or its file, is not: said where the text would
              // be, and Try again asks for all of it once more. Before "Still processing…":
              // a check on a page still being read that got no answer ends the checks, and
              // the page must not go on saying it waits.
              <Failure
                message={error}
                onRetry={() => {
                  setError(null);
                  setAttempt((n) => n + 1);
                }}
              />
            ) : item.status !== "ready" ? (
              <Status className="muted">Still processing…</Status>
            ) : content === null && item.type !== "video" && item.type !== "audio" ? (
              <Loading rows={8} label="Loading the text…" />
            ) : null}
            {drawn?.missing ? <p className="meta text-missing">{heard(drawn.missing)}</p> : null}
            <div ref={articleRef} lang={language} data-testid="reader" />
            <RecordingMoves
              recordings={recordings}
              about={{ title: heading, artist: item.author ?? item.site ?? "" }}
            />
            {item.status === "ready" && item.shelf !== "reference" ? (
              <EndOfItem
                item={item}
                next={neighbours.shown}
                onNear={() => void neighbours.show()}
                onDone={() => void moveTo("done")}
              />
            ) : null}
          </div>
          {item.status === "ready" ? (
            // Kept mounted while closed, so opening it shows what has already loaded.
            <aside
              ref={railRef}
              className="reader-rail"
              id="item-rail"
              aria-label="Details"
              tabIndex={-1}
              hidden={!detailsOpen}
              onKeyDown={(e) => {
                if (e.key === "Escape" && !(e.target as Element).closest("textarea, input")) {
                  e.stopPropagation();
                  showDetails(false);
                }
              }}
            >
              <div className="rail-close">
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Close details"
                  onClick={() => showDetails(false)}
                >
                  <Icon name="close" size={16} />
                </button>
              </div>
              <ItemDetails
                api={api}
                item={item}
                onItem={setItem}
                contents={
                  <Contents
                    viewRef={viewRef}
                    drawn={viewReady}
                    shown={detailsOpen}
                    onGo={() => {
                      if (detailsAsSheet()) showDetails(false);
                    }}
                  />
                }
                marks={marks}
              />
            </aside>
          ) : highlights.length === 0 && notes.length === 0 ? null : (
            // A page that could not be read, or is not read yet, has no text to highlight: its
            // highlights and notes are shown only when it has some, from before a capture failed.
            marks
          )}
        </div>
      )}

      {offered && (
        <SelectionPanel
          byTouch={byTouch}
          onHighlight={(withNote) => void highlightSelection(withNote)}
        />
      )}

      {imageTarget && (
        <ImagePanel
          target={imageTarget}
          onCapture={(withNote) => void captureImage(withNote)}
          onClose={() => setImageTarget(null)}
        />
      )}

      {linkTarget && (
        <LinkPanel api={api} target={linkTarget} onClose={() => setLinkTarget(null)} />
      )}

      {capturingRegion && (
        <Status className="floating region-help">
          {phone
            ? "Drag a rectangle on a page, or press two of its corners."
            : "Drag a rectangle on a page, or press two of its corners. With the keyboard, the arrows move a frame, Shift and the arrows size it, and Enter captures it. Esc cancels."}
        </Status>
      )}

      {activeHighlight && (
        <HighlightPanel
          api={api}
          item={item}
          highlight={activeHighlight}
          note={
            notes.find((n) => n.targetType === "highlight" && n.targetId === activeHighlight.id) ??
            null
          }
          noteFirst={noteFirst === activeHighlight.id}
          standsAt={placeOfHighlight}
          actions={markActions}
          onClose={() => setActive(null)}
        />
      )}
      {sharing.reporting ? (
        <ReportDialog
          api={api}
          itemId={itemId}
          onShared={sharing.onShared}
          onClose={() => sharing.setReporting(false)}
        />
      ) : null}
    </article>
  );
}
