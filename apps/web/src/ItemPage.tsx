import {
  contentText,
  formatTime,
  isLong,
  type LongRecording,
  type MediaTime,
  ReaderView,
  type Selector,
} from "@library/reader";
import { OUTBOX_SENT } from "./outbox";
import { shareOut } from "./share";
import "@library/reader/reader.css";
import {
  type Block,
  type BlockTranscript,
  type CreateCapture,
  type Highlight,
  type Item,
  type ItemContent,
  type ItemReport,
  type MediaPlace,
  type Note,
  REPORT_DAYS,
  withPlace,
} from "@library/schema";
import { youtubeVideoId } from "@library/schema/urls";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Api } from "./api";
import { useBarsAway } from "./bars";
import { libraryChanged } from "./events";
import { Icon } from "./Icon";
import { ItemDetails } from "./ItemDetails";
import { Failure, Loading, Menu } from "./Layout";
import { libraryPlace, movedNotice, movesFor, SHELF_LABEL } from "./Library";
import { MEDIA_POLL_MS, type MediaHandle, MediaPanel, RecordingMoves } from "./Media";
import { NoteEditor } from "./NoteEditor";
import { notify } from "./notify";
import { type PageRenderer, PdfView, pdfRenderer } from "./PdfView";
import { Popover } from "./Popover";
import {
  detailsAsSheet,
  READING_SIZES,
  READING_WIDTHS,
  readAutoHighlight,
  readDetailsOpen,
  storeDetailsOpen,
  useReadingText,
} from "./Reading";
import { countWords, fractionRead, ReadingPosition } from "./ReadingPosition";
import { ReportDialog, SharedLine } from "./ReportProblem";
import { usePageTitle } from "./title";
import { useMedia } from "./use-media";

/** Quiet time after scrolling before the reading position is saved. */
export const PROGRESS_SAVE_MS = 1000;
/**
 * A selection made with a finger is still being adjusted with its handles: its toolbar waits until
 * the selection has kept still this long, and sits at the bottom of the screen, clear of the
 * system's own menu and handles (#393).
 */
export const TOUCH_SELECTION_SETTLE_MS = 600;
/** No anchor: the panel sits at the bottom of the window. */
const AT_THE_BOTTOM = () => null;

/** How often an item that is still being processed is checked again. */
export const PROCESSING_POLL_MS = 3000;

const PROGRESS_LABEL: Record<Item["progress"], string> = {
  unread: "Unread",
  in_progress: "In progress",
  finished: "Read to the end",
};

/** How often captures still being described are checked again, and for how long. */
export const CAPTURE_POLL_MS = 5000;
const CAPTURE_POLLS = 12;

const CAPTURE_LABEL: Record<Highlight["kind"], string> = {
  text: "Highlight",
  image: "Image",
  pdf_region: "PDF region",
  video_moment: "Video moment",
};

/** The address of the video in the text a moment is of; null for anything else (decision 1054). */
const videoInText = (h: Highlight | undefined): string | null =>
  h?.kind === "video_moment" ? (h.capture?.source ?? null) : null;

/** Whether an image element in the reader shows the image a capture was taken from. */
function showsSource(img: HTMLImageElement, source: string): boolean {
  const src = img.getAttribute("src") ?? "";
  return (
    src === source || img.src === source || (source.startsWith("/") && img.src.endsWith(source))
  );
}

/** The text without what is folded under its players, wherever they stand in it. */
const withoutTranscripts = (blocks: Block[]): Block[] =>
  JSON.parse(
    JSON.stringify(blocks, (key, value) => (key === "transcript" ? undefined : value)),
  ) as Block[];

/** The share of a video or a recording from which it counts as played to its end, as the API has it. */
const PLAYED_OUT = 0.97;

/**
 * Where the player of an item that is a video or a recording starts: where it was left, or its
 * beginning when it was never played or was played to its end.
 */
export function leftAt(item: Pick<Item, "mediaPosition" | "readingFraction">): number | null {
  const at = item.mediaPosition ?? 0;
  return at > 0 && item.readingFraction < PLAYED_OUT ? at : null;
}

/** How often the playback position of video and audio is saved while it plays. */
export const POSITION_SAVE_MS = 5000;

/**
 * The reading view of one item, with its highlights and notes. A PDF shows its original pages; a
 * video or audio item its player above the transcript. `renderPdf` draws PDF pages (replaced in
 * tests, where there is no canvas).
 */
export function ItemPage({
  api,
  itemId,
  renderPdf = pdfRenderer,
  startAt = null,
  startHighlight = null,
}: {
  api: Api;
  itemId: string;
  renderPdf?: (data: ArrayBuffer) => Promise<PageRenderer>;
  /** Opens a video or audio item's player at this second (`?t=`, a video moment's link). */
  startAt?: number | null;
  /** The highlight the link names (`#highlight-<id>`): a moment of a video in the text is played. */
  startHighlight?: string | null;
}) {
  const [item, setItem] = useState<Item | null>(null);
  usePageTitle(item ? (item.title ?? item.site ?? hostOf(item.url)) : null);
  useBarsAway();
  const [deleted, setDeleted] = useState(false);
  /** The page's share with the admin (Report a problem), and whether its dialog is open. */
  const [report, setReport] = useState<ItemReport | null>(null);
  const [reporting, setReporting] = useState(false);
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
  const [selection, setSelection] = useState<Selector | null>(null);
  /** The last press was a finger's, so a selection now is being made with handles. */
  const touchRef = useRef(false);
  /** A finger's selection has kept still long enough to offer Highlight. */
  const [settled, setSettled] = useState(true);
  /** The selection shown was made with a finger: its panel sits at the bottom. */
  const [byTouch, setByTouch] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  /** The highlight just made with "Highlight and add note": its note field opens at once. */
  const [noteFirst, setNoteFirst] = useState<string | null>(null);
  /** The row of the details whose note field is open: a highlight's id, or a note's own. */
  const [noting, setNoting] = useState<string | null>(null);
  /** An image in the reader the owner clicked, offered for capture. */
  const [imageTarget, setImageTarget] = useState<{
    src: string;
    alt: string;
    element: HTMLElement;
  } | null>(null);
  /** A link in the content the owner clicked: add it to the Library, or open it (decision 362). */
  const [linkTarget, setLinkTarget] = useState<{
    url: string;
    element: HTMLElement;
    state: "idle" | "saving" | "saved" | "failed";
  } | null>(null);
  /** A press that began in the content is still down: the selection is not finished yet. */
  const [selecting, setSelecting] = useState(false);
  const [capturingRegion, setCapturingRegion] = useState(false);
  /** Details (summary, Topics, highlights, links) are shown only when asked for: text first. */
  const [detailsOpen, setDetailsOpen] = useState(readDetailsOpen);
  const [readingText, setReadingText] = useReadingText();
  // What the bar has no room for is under More (#385): on a phone a PDF's region capture, and on
  // the narrowest phones every move but the first. At 320 pixels the bar ran 31 past the window,
  // and a PDF's bar 50 past it on any phone.
  const phone = useMedia("(max-width: 800px)");
  const tight = useMedia("(max-width: 359px)");
  const detailsButton = useRef<HTMLButtonElement>(null);
  const railRef = useRef<HTMLElement>(null);
  const showDetails = useCallback((open: boolean) => {
    setDetailsOpen(open);
    storeDetailsOpen(open);
    // Opened, the keyboard follows into the details; closed, it comes back to the button.
    requestAnimationFrame(() => (open ? railRef.current : detailsButton.current)?.focus());
  }, []);
  // A window narrowed (an iPad turned upright) with the column open does not turn it into a sheet
  // over the text: the details close, and the owner's choice for wide screens is kept.
  useEffect(() => {
    if (!detailsOpen || typeof matchMedia !== "function") return;
    const narrow = matchMedia("(max-width: 1279px)");
    if (narrow.matches || !narrow.addEventListener) return;
    const onChange = () => {
      if (narrow.matches) setDetailsOpen(false);
    };
    narrow.addEventListener("change", onChange);
    return () => narrow.removeEventListener("change", onChange);
  }, [detailsOpen]);
  // As a sheet over the text, a press anywhere outside it (but in a popover) puts it away.
  useEffect(() => {
    if (!detailsOpen) return;
    const onPress = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!detailsAsSheet() || !target?.closest) return;
      if (target.closest("#item-rail, .popover") || detailsButton.current?.contains(target)) return;
      setDetailsOpen(false);
      storeDetailsOpen(false);
    };
    // Esc puts the sheet away wherever the focus is, unless a field or a popover has it.
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as Element | null;
      if (event.key !== "Escape" || !detailsAsSheet() || document.querySelector(".popover")) return;
      if (target?.closest?.("textarea, input, [role='dialog']")) return;
      showDetails(false);
    };
    document.addEventListener("pointerdown", onPress);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPress);
      document.removeEventListener("keydown", onKey);
    };
  }, [detailsOpen, showDetails]);
  const articleRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<ReaderView | PdfView | null>(null);
  const mediaRef = useRef<MediaHandle | null>(null);
  // The latest highlights, for click handlers set up once per render of the content.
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
    [showDetails],
  );
  // A link to a moment of a video in the text is that video's time, not the item's own player's.
  // Known from the first draw, and still when the moment is deleted while the page is open.
  const inText = useRef(new Set<string>());
  for (const h of highlights) if (videoInText(h)) inText.current.add(h.id);
  // Where the item's own player was left, as the item said when the page opened (#533): read
  // once, since every save of the place while it plays comes back as a new item.
  const left = useRef<number | null | undefined>(undefined);
  const ownStart =
    startHighlight && inText.current.has(startHighlight) ? null : (startAt ?? left.current ?? null);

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
    // Opening counts as a touch, and brings a Stacks item the Librarian resurfaced back to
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
  const captureMomentRef = useRef<(src: string, at: number) => Promise<void>>(async () => {});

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
    const onImageClick = (event: Event) => {
      const target = event.target as HTMLElement;
      if (!(target instanceof HTMLImageElement) || !target.closest(".reader-image")) return;
      // A drawing is held in the text itself, and has no address a capture could name.
      if (target.closest(".reader-drawing")) return;
      setImageTarget({
        src: target.getAttribute("src") ?? target.src,
        alt: target.alt,
        element: target,
      });
    };
    // Clicking a link offers to add it to the Library or to open it in a new tab, instead of
    // leaving the item. A click with a modifier key, or on a link within the page, is the
    // browser's; a link inside a highlight opens the highlight (the reading view sees to that).
    const onLinkClick = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]");
      // A highlight's mark is drawn around the text inside the link, or around the link: a click
      // on it opens the highlight (the reading view's own handler), not the link.
      const target = event.target as Element | null;
      if (!link || !root.contains(link) || target?.closest?.("mark") || link.closest("mark"))
        return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
        return;
      const href = link.getAttribute("href") ?? "";
      if (!/^https?:\/\//i.test(href)) return;
      event.preventDefault();
      // A drag across the link's text ends in a click too: that is a selection, not a visit, so
      // the page stays and only the selection's own panel shows.
      const selected = document.getSelection();
      if (
        selected?.rangeCount &&
        !selected.isCollapsed &&
        selected.getRangeAt(0).intersectsNode(link)
      )
        return;
      setLinkTarget({ url: link.href, element: link, state: "idle" });
    };
    let view: ReaderView | PdfView | null = null;
    let cancelled = false;
    let renderer: PageRenderer | null = null;
    if (isPdf) {
      Promise.all([api.layout(itemId), api.file(itemId)])
        .then(async ([layout, data]) => {
          const render = await renderPdf(data);
          if (cancelled) {
            render.destroy?.();
            return;
          }
          renderer = render;
          view = new PdfView(root, layout, contentText(drawn.blocks), render, {
            onHighlightClick,
          });
          viewRef.current = view;
          if (restoreOffset) view.scrollToOffset(restoreOffset);
          setViewReady((n) => n + 1);
        })
        .catch(failLoad);
    } else {
      view = new ReaderView(root, drawn.blocks, {
        onHighlightClick,
        onTimeClick: (seconds) => mediaRef.current?.seek(seconds),
        onGetTranscript: (src) => getTranscriptRef.current(src),
        onCaptureMoment: (src, at) => captureMomentRef.current(src, at),
        placeOf: (src) => places.current.find((place) => place.src === src)?.at,
        onMediaTime,
        onRecordings: setRecordings,
      });
      hideRepeatedTitle(root, title);
      // Clicking an image in the content offers to capture it (decision 217).
      root.addEventListener("click", onImageClick);
      root.addEventListener("click", onLinkClick);
      viewRef.current = view;
      if (restoreOffset) view.scrollToOffset(restoreOffset);
      setViewReady((n) => n + 1);
    }
    return () => {
      cancelled = true;
      root.removeEventListener("click", onImageClick);
      root.removeEventListener("click", onLinkClick);
      view?.destroy();
      renderer?.destroy?.();
      viewRef.current = null;
      setRecordings([]);
    };
  }, [drawn, isPdf]);

  // Opened by a link to a moment of a video in the text: that video, from its second. Once: a
  // text that is drawn again does not play it again.
  const opened = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: viewReady is when the view exists
  useEffect(() => {
    if (!viewRef.current || !startHighlight || opened.current === startHighlight) return;
    const moment = highlightsRef.current.find((h) => h.id === startHighlight);
    const at = moment?.capture?.at ?? null;
    if (!videoInText(moment) || at === null) return;
    opened.current = startHighlight;
    playFrom(startHighlight, at);
  }, [startHighlight, viewReady, playFrom]);

  // A saved YouTube page's poster is hidden: the player above the content already shows the video.
  const itemType = item?.type ?? null;
  const itemUrl = item?.url ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: viewReady is when the view exists
  useEffect(() => {
    const root = articleRef.current;
    if (root && itemType && itemUrl) hideVideoPoster(root, { type: itemType, url: itemUrl });
  }, [itemType, itemUrl, content, viewReady]);

  // Changes made offline were sent: the highlights and notes take their real ids (decision 484).
  useEffect(() => {
    const reload = () =>
      void api.listHighlights(itemId).then(
        (annotations) => {
          setHighlights(annotations.highlights);
          setNotes(annotations.notes);
        },
        () => {},
      );
    window.addEventListener(OUTBOX_SENT, reload);
    return () => window.removeEventListener(OUTBOX_SENT, reload);
  }, [api, itemId]);

  // Images the owner captured are marked in the content.
  // biome-ignore lint/correctness/useExhaustiveDependencies: viewReady is when the view exists
  useEffect(() => {
    const root = articleRef.current;
    if (!root || isPdf) return;
    const sources = highlights.flatMap((h) =>
      h.kind === "image" && h.capture?.source ? [h.capture.source] : [],
    );
    for (const img of Array.from(root.querySelectorAll<HTMLImageElement>(".reader-image img")))
      img.closest(".reader-image")?.classList.toggle(
        "captured",
        sources.some((source) => showsSource(img, source)),
      );
  }, [highlights, content, viewReady, isPdf]);

  // Captures are described in the background: look again until their descriptions are in.
  const describing = highlights.some((h) => h.capture?.descriptionStatus === "pending");
  useEffect(() => {
    if (!describing) return;
    let polls = 0;
    const timer = setInterval(() => {
      if (++polls > CAPTURE_POLLS) return clearInterval(timer);
      api
        .listHighlights(itemId)
        .then((annotations) => setHighlights(annotations.highlights))
        .catch(() => {});
    }, CAPTURE_POLL_MS);
    return () => clearInterval(timer);
  }, [api, itemId, describing]);

  // Show highlights; those with a note are marked. Runs again once the content is rendered.
  // biome-ignore lint/correctness/useExhaustiveDependencies: viewReady is when the view exists
  useEffect(() => {
    const noted = new Set(notes.filter((n) => n.targetType === "highlight").map((n) => n.targetId));
    const view = viewRef.current;
    if (view instanceof PdfView)
      view.setHighlights(
        highlights.flatMap((h) =>
          h.rects ? [{ id: h.id, rects: h.rects, hasNote: noted.has(h.id) }] : [],
        ),
      );
    else
      view?.setHighlights(
        highlights.flatMap((h) =>
          h.position ? [{ id: h.id, position: h.position, hasNote: noted.has(h.id) }] : [],
        ),
      );
  }, [highlights, notes, content, viewReady]);

  // Offer to highlight whatever the reader selects in the content.
  // With a finger, the first word is selected by a long press and the handles then drag it to a
  // sentence: Highlight waits until the selection keeps still (#393).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onDown = (event: PointerEvent) => {
      touchRef.current = event.pointerType === "touch";
    };
    // A selection made from a keyboard (Shift and the arrows, Cmd+A) is no finger's.
    const onKey = () => {
      touchRef.current = false;
    };
    const update = () => {
      const current = viewRef.current?.currentSelection() ?? null;
      setSelection(current);
      setByTouch(touchRef.current);
      clearTimeout(timer);
      if (current && touchRef.current) {
        setSettled(false);
        timer = setTimeout(() => setSettled(true), TOUCH_SELECTION_SETTLE_MS);
      } else setSettled(true);
    };
    document.addEventListener("pointerdown", onDown, { capture: true });
    document.addEventListener("keydown", onKey, { capture: true });
    document.addEventListener("selectionchange", update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", onDown, { capture: true });
      document.removeEventListener("keydown", onKey, { capture: true });
      document.removeEventListener("selectionchange", update);
    };
  }, []);

  // Save the reading position after scrolling stops, and when the page is hidden. Video and audio
  // save their playback position instead (below).
  const loaded = item !== null;
  const isMedia = item?.type === "video" || item?.type === "audio";
  const lineWhenAway = useRef<HTMLSpanElement>(null);
  // How long the text is, for "12 min left" in the bar; counted once for a text. A transcript
  // folded under a player is not on the way to the end.
  const words = useMemo(
    () => (content ? countWords(contentText(withoutTranscripts(content.blocks))) : 0),
    [content],
  );
  useEffect(() => {
    if (!content || !loaded || isMedia) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let dirty = false;
    const save = (keepalive: boolean) => {
      const view = viewRef.current;
      const article = articleRef.current;
      if (!view || !article || !dirty) return;
      dirty = false;
      api
        .saveProgress(
          itemId,
          {
            offset: view.offsetAtTop(),
            ...(view instanceof PdfView ? { page: view.pageAtTop() } : {}),
            fraction: fractionRead(article),
          },
          keepalive,
        )
        .then((saved) => setItem(saved))
        .catch(() => {});
    };
    const onScroll = () => {
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(() => save(false), PROGRESS_SAVE_MS);
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") save(true);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("visibilitychange", onHide);
    return () => {
      clearTimeout(timer);
      save(true);
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [api, itemId, content, loaded, isMedia]);

  // Save the playback position of video and audio while it plays, at most every few seconds.
  const lastPosition = useRef(0);
  const onPosition = useCallback(
    (seconds: number, duration: number) => {
      const now = Date.now();
      if (now - lastPosition.current < POSITION_SAVE_MS || !(duration > 0)) return;
      lastPosition.current = now;
      api
        .saveProgress(itemId, {
          position: Math.max(0, seconds),
          fraction: Math.min(1, Math.max(0, seconds / duration)),
        })
        .then((saved) => setItem(saved))
        .catch(() => {});
    },
    [api, itemId],
  );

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
      document.getSelection()?.removeAllRanges();
      setSelection(null);
      if (withNote) setNoteFirst(created.highlight.id);
      if (open) setActive(created.highlight.id);
    } catch (e) {
      fail(e);
    }
  }
  const highlightRef = useRef(highlightSelection);
  highlightRef.current = highlightSelection;

  // A selection made with a mouse or pen is highlighted when the button is released, unless the
  // owner turned that off in Membership. On a touch screen the selection is adjusted with its
  // handles after the finger lifts, so there the Highlight button next to it is used instead.
  useEffect(() => {
    let began = false;
    // One highlight at a time: a second release before the first is stored is left alone.
    let creating = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A button released outside the window sends no pointerup here: the next move without a
    // button down, or leaving the window, ends the selecting instead (#275).
    const onLost = (event?: PointerEvent) => {
      if (!began || (event && event.buttons !== 0)) return;
      began = false;
      setSelecting(false);
    };
    const onDown = (event: PointerEvent) => {
      // Only the main button selects: a right click on a selection (to copy it) is left alone.
      began = event.button === 0 && !!articleRef.current?.contains(event.target as Node);
      if (began) setSelecting(true);
    };
    const onUp = (event: PointerEvent) => {
      if (!began) return;
      began = false;
      if (event.pointerType === "touch" || !readAutoHighlight()) return setSelecting(false);
      // The selection settles after the release (a double click selects its word then). The
      // Highlight button stays away until the highlight is made, so it does not flash by.
      clearTimeout(timer);
      timer = setTimeout(() => {
        const selected = viewRef.current?.currentSelection() ?? null;
        // A selection over an existing highlight would make a second one by accident: there the
        // Highlight button is offered, as with the setting off. The same goes for a selection
        // without a position in the text (a PDF page), which cannot be checked for that.
        const position = selected?.position;
        const overlaps =
          !position ||
          highlightsRef.current.some(
            (h) => h.position && h.position.start < position.end && h.position.end > position.start,
          );
        if (!selected || overlaps || creating) return setSelecting(false);
        creating = true;
        void highlightRef.current(false, selected, true).finally(() => {
          creating = false;
          setSelecting(false);
        });
      }, 0);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
    document.addEventListener("pointermove", onLost);
    const onBlur = () => onLost();
    window.addEventListener("blur", onBlur);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      document.removeEventListener("pointermove", onLost);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  async function saveLink() {
    if (!linkTarget) return;
    const target = linkTarget;
    setLinkTarget({ ...target, state: "saving" });
    try {
      await api.save(target.url);
      libraryChanged();
      setLinkTarget((now) => (now?.element === target.element ? { ...now, state: "saved" } : now));
    } catch {
      setLinkTarget((now) => (now?.element === target.element ? { ...now, state: "failed" } : now));
    }
  }

  /** Where the selection is on screen: its last line, where the pointer or finger ended. */
  const selectionAnchor = useCallback(() => {
    const selected = document.getSelection();
    if (!selected || selected.rangeCount === 0 || selected.isCollapsed) return null;
    const rects = selected.getRangeAt(0).getClientRects?.();
    return rects?.length ? (rects[rects.length - 1] as DOMRect) : null;
  }, []);
  /** Where a highlight is on screen: its first mark in the text, if it has one. */
  const highlightAnchor = useCallback(
    () =>
      active
        ? (articleRef.current
            ?.querySelector(`mark[data-highlight="${active.replace(/["\\]/g, "\\$&")}"]`)
            ?.getBoundingClientRect() ?? null)
        : null,
    [active],
  );

  async function capture(body: CreateCapture, withNote = false) {
    try {
      const created = await api.createCapture(itemId, body);
      setHighlights((list) => [...list, created.highlight]);
      if (withNote) setActive(created.highlight.id);
    } catch (e) {
      fail(e);
    }
  }

  async function captureImage(withNote: boolean) {
    if (!imageTarget) return;
    const { src, alt } = imageTarget;
    setImageTarget(null);
    await capture({ kind: "image", source: src, alt }, withNote);
  }

  function toggleRegionCapture() {
    const view = viewRef.current;
    if (!(view instanceof PdfView)) return;
    if (capturingRegion) {
      view.cancelRegion();
      setCapturingRegion(false);
      return;
    }
    setCapturingRegion(true);
    view.captureRegion(
      (rect, image) => {
        setCapturingRegion(false);
        if (!image) {
          notify({
            name: "reader-failed",
            text: "That page is not drawn yet. Scroll it into view and try again.",
          });
          return;
        }
        void capture({ kind: "pdf_region", rect, image });
      },
      () => setCapturingRegion(false),
    );
  }

  async function captureMoment() {
    const player = mediaRef.current;
    if (!player) return;
    const at = Math.max(0, player.position());
    const image = await player.frame();
    await capture({ kind: "video_moment", at, ...(image ? { image } : {}) });
  }
  captureMomentRef.current = (src, at) => capture({ kind: "video_moment", src, at });

  const noteFor = useCallback(
    (highlightId: string) =>
      notes.find((n) => n.targetType === "highlight" && n.targetId === highlightId) ?? null,
    [notes],
  );
  const itemNotes = useMemo(() => notes.filter((n) => n.targetType === "item"), [notes]);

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
      // The row's field goes with its note: left open it would stand empty and offer to save
      // the note that was just removed. A highlight's row is open under the highlight's id.
      setNoting((open) => (open === note.id || open === note.targetId ? null : open));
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

  // Whether the page is shared with the admin: asked beside the page, and never in its way. A
  // page read offline shows no line, since the answer is not kept on the device.
  useEffect(() => {
    let cancelled = false;
    setReport(null);
    setReporting(false);
    api.itemReport(itemId).then(
      (shared) => {
        if (!cancelled) setReport(shared);
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [api, itemId]);

  /** The page was shared: say so, with the way to take it back from wherever the notice is read. */
  function shared(made: ItemReport) {
    setReport(made);
    setReporting(false);
    notify({
      name: `report:${itemId}`,
      text: `Shared with the admin for ${REPORT_DAYS} days.`,
      action: {
        label: "Undo",
        run: async () => {
          await api.stopItemReport(itemId);
          if (showing.current === itemId) setReport(null);
        },
      },
    });
  }

  async function stopSharing() {
    try {
      await api.stopItemReport(itemId);
      setReport(null);
      notify({ name: `report:${itemId}`, text: "No longer shared with the admin." });
    } catch (e) {
      fail(e);
    }
  }

  const isReadingOrReference = (shelf: Item["shelf"]) =>
    shelf === "reading" || shelf === "reference";

  /**
   * Done, Archive, Keep as reference or Back to Reading. The notice's Undo moves it back, also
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
          else setSelection(view.currentSelection());
        })
        .catch(fail),
    [api, itemId, fail],
  );

  // How the transcripts of the players in the text stand (docs/mixed-media.md, step 2): said
  // under each player, and looked at again while one is being made. Read offline nothing is said.
  const getTranscriptRef = useRef<(src: string) => void>(() => {});
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new draw has no states yet
  useEffect(() => {
    const view = viewRef.current;
    if (!(view instanceof ReaderView) || !view.hasPlayers()) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let states: BlockTranscript[] = [];
    // Each arrival is fetched once, so an answer that never agrees with the text asks for no more.
    const fetched = new Set<string>();
    const show = (now: BlockTranscript[]) => {
      states = now;
      view.setTranscripts(now);
    };
    const look = async () => {
      clearTimeout(timer);
      try {
        const { body } = await api.media(itemId);
        if (cancelled) return;
        const arrived = body.filter(
          ({ src, status }) => status === "done" && !fetched.has(src) && !view.hasTranscript(src),
        );
        for (const { src } of arrived) fetched.add(src);
        if (arrived.length) await reloadContent();
        if (cancelled) return;
        show(body);
      } catch {
        if (cancelled) return;
      }
      clearTimeout(timer);
      if (states.some(({ status }) => status === "pending"))
        timer = setTimeout(() => void look(), MEDIA_POLL_MS);
    };
    getTranscriptRef.current = (src) => {
      const before = states;
      show(states.map((s) => (s.src === src ? { src, status: "pending", error: null } : s)));
      clearTimeout(timer);
      api.requestBlockTranscript(itemId, src).then(
        () => {
          if (!cancelled) void look();
        },
        (e) => {
          fail(e);
          if (cancelled) return;
          show(before);
          void look();
        },
      );
    };
    void look();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      getTranscriptRef.current = () => {};
    };
  }, [api, itemId, drawn, isPdf, reloadContent, fail]);

  const playButton = (h: Highlight) => {
    const at = h.capture?.at ?? h.time?.start;
    return (
      at !== undefined &&
      at !== null && (
        <button
          type="button"
          aria-label={`Play from ${formatTime(at)}`}
          onClick={() => playFrom(h.id, at)}
        >
          ▶ {formatTime(at)}
        </button>
      )
    );
  };

  /** What a capture shows: its image, its description, and the text that goes with it. */
  const captureView = (h: Highlight) => {
    const c = h.capture;
    if (!c) return null;
    return (
      <>
        <p className="capture-kind">{CAPTURE_LABEL[h.kind]}</p>
        {c.mediaType ? (
          <img
            className="capture-media"
            src={api.captureMediaUrl(h.id)}
            alt={c.description ?? h.quote ?? CAPTURE_LABEL[h.kind]}
            loading="lazy"
          />
        ) : null}
        <p data-testid="capture-description">
          {c.description ??
            (c.descriptionStatus === "pending"
              ? "Describing…"
              : c.descriptionStatus === "skipped"
                ? item?.doNotProcess || !videoInText(h)
                  ? "Not described: this item is never sent to a model."
                  : "Not described: the app cannot see this video."
                : "No description could be made.")}
        </p>
        {h.quote ? (
          <blockquote style={{ whiteSpace: "pre-wrap", margin: 0 }}>{h.quote}</blockquote>
        ) : null}
      </>
    );
  };

  /**
   * A highlight's place in the text or on its page. Where the details are a sheet over the text
   * they step aside first, or what they point at stays behind them.
   */
  const showMark = (id: string) => {
    if (detailsAsSheet()) showDetails(false);
    const view = viewRef.current;
    const mark = view instanceof ReaderView ? view.reveal(id) : view?.markOf(id);
    mark?.scrollIntoView({ block: "center" });
  };

  // A row of the details is what the owner marked or wrote, and one quiet menu (decision 835):
  // pressing a quote shows it in the text, as a row's title opens its item, and what changes the
  // row (a note added, edited or removed, the highlight deleted) is behind More.
  const marksSection = (
    <section aria-label="Highlights and notes" className="item-marks rail-section">
      <h2 className="rail-heading">Highlights and notes</h2>
      <h3>Notes on this item</h3>
      <ul aria-label="Item notes" className="rail-list">
        {itemNotes.map((note) => (
          <li key={note.id} className="mark-row">
            <div className="mark-what">
              <NoteEditor
                note={note}
                label="Add note"
                editing={noting === note.id}
                onEditing={(on) => setNoting(on ? note.id : null)}
                onSave={(body) => saveNote("item", itemId, note, body)}
              />
            </div>
            <Menu label="More for this note">
              <button type="button" onClick={() => setNoting(note.id)}>
                Edit note
              </button>
              <button type="button" className="danger" onClick={() => void removeNote(note)}>
                Remove note
              </button>
            </Menu>
          </li>
        ))}
      </ul>
      <NoteEditor
        key={`new-${itemNotes.length}`}
        note={null}
        label="Add a note to this item"
        onSave={(body) => saveNote("item", itemId, null, body)}
      />
      <h3>Highlights</h3>
      {highlights.length === 0 ? (
        <p className="muted">
          No highlights yet. Select text to highlight it
          {isPdf
            ? ", or capture a region of a page"
            : item?.type === "video"
              ? ", or capture a moment of the video"
              : ", or click an image to capture it"}
          .
        </p>
      ) : (
        <ol aria-label="Highlights" className="rail-list">
          {highlights.map((h) => {
            const note = noteFor(h.id);
            const inText = h.kind === "text" && h.position !== null;
            return (
              <li key={h.id} id={`highlight-${h.id}`} className="mark-row">
                <div className="mark-what">
                  {h.capture ? (
                    captureView(h)
                  ) : inText ? (
                    <blockquote>
                      <button
                        type="button"
                        className="quote-link"
                        title="Show in text"
                        onClick={() => showMark(h.id)}
                      >
                        {h.quote}
                      </button>
                    </blockquote>
                  ) : (
                    <blockquote>{h.quote}</blockquote>
                  )}
                  {h.kind === "text" && h.position === null && (
                    <p className="mark-lost">Not found in the current text of this item.</p>
                  )}
                  <NoteEditor
                    note={note}
                    label="Add note"
                    editing={noting === h.id}
                    onEditing={(on) => setNoting(on ? h.id : null)}
                    onSave={(body) => saveNote("highlight", h.id, note, body)}
                  />
                  {playButton(h)}
                  {h.kind === "pdf_region" && (
                    <button type="button" onClick={() => showMark(h.id)}>
                      Show on the page
                    </button>
                  )}
                </div>
                <Menu label="More for this highlight">
                  <button type="button" onClick={() => setNoting(h.id)}>
                    {note ? "Edit note" : "Add note"}
                  </button>
                  {note ? (
                    <button type="button" className="danger" onClick={() => void removeNote(note)}>
                      Remove note
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="danger"
                    onClick={() => void removeHighlight(h.id)}
                  >
                    {h.capture ? "Delete capture" : "Delete highlight"}
                  </button>
                </Menu>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );

  // The way back opens the bar in every state: while the item loads, and when it cannot be shown.
  // Back to the Library view the owner came from (Reference, All with its filters…).
  const back = (
    <a className="icon-button" href={libraryPlace()} aria-label="Back to the Library">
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

  const heading = item.title ?? item.site ?? hostOf(item.url);
  const canOpenOriginal = !item.url.startsWith("upload:");
  // A page that could not be read is not marked Done or archived from here: what it offers is
  // to read it again, or to delete it (#375). Its row in the Library keeps the moves.
  const failed = item.status === "failed";
  const bar = failed
    ? []
    : movesFor(item.shelf)
        // Reading and Reference swap from the More menu.
        .filter((m) => !(isReadingOrReference(item.shelf) && isReadingOrReference(m.to)));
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
      data-kind={item.type === "video" ? "video" : undefined}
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
            onClick={() => showDetails(!detailsOpen)}
          >
            Details
          </button>
        ) : null}
        {deleted ? null : (
          <Menu label="More for this item">
            {tight
              ? bar.slice(1).map((m) => (
                  <button key={m.to} type="button" onClick={() => void moveTo(m.to)}>
                    {m.label}
                  </button>
                ))
              : null}
            {canCapture && phone ? (
              <button type="button" onClick={toggleRegionCapture}>
                {capturingRegion ? "Cancel region capture" : "Capture a region"}
              </button>
            ) : null}
            {isReadingOrReference(item.shelf) && !failed ? (
              <button
                type="button"
                onClick={() => void moveTo(item.shelf === "reading" ? "reference" : "reading")}
              >
                {item.shelf === "reading" ? "Keep as reference" : "Move to Reading"}
              </button>
            ) : null}
            {canOpenOriginal ? (
              <a href={item.url} rel="noopener noreferrer" target="_blank">
                Open original
              </a>
            ) : null}
            {canOpenOriginal ? (
              <button
                type="button"
                onClick={() => {
                  // Where there is no share sheet the link is copied, and a notice says so
                  // (decision 827): until then only a screen reader was told.
                  void shareOut({ title: item.title ?? item.url, url: item.url }).then((done) => {
                    if (done === "copied") notify({ name: "copied", text: "Link copied." });
                  }, fail);
                }}
              >
                Share
              </button>
            ) : null}
            {/* The text's size and its lines (decision 834): set once, so under More, where the
                bar stays as it is. A choice keeps the menu open, to see the text change. */}
            {item.status === "ready" ? (
              <>
                <hr />
                {/* biome-ignore lint/a11y/useSemanticElements: a group of buttons, not a form's fieldset. */}
                <div className="menu-choice" role="group" aria-label="Text size">
                  <span aria-hidden="true">Text</span>
                  <span className="segmented">
                    {READING_SIZES.map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        className="small"
                        aria-pressed={readingText.size === value}
                        onClick={(event) => {
                          event.stopPropagation();
                          setReadingText({ size: value });
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </span>
                </div>
                {/* biome-ignore lint/a11y/useSemanticElements: a group of buttons, not a form's fieldset. */}
                <div className="menu-choice lines" role="group" aria-label="Lines">
                  <span aria-hidden="true">Lines</span>
                  <span className="segmented">
                    {READING_WIDTHS.map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        className="small"
                        aria-pressed={readingText.width === value}
                        onClick={(event) => {
                          event.stopPropagation();
                          setReadingText({ width: value });
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </span>
                </div>
                <hr />
              </>
            ) : null}
            {report ? (
              <button type="button" onClick={() => void stopSharing()}>
                Stop sharing with the admin
              </button>
            ) : (
              <button type="button" onClick={() => setReporting(true)}>
                Report a problem…
              </button>
            )}
            <button type="button" className="danger" onClick={() => void removeItem()}>
              Delete
            </button>
          </Menu>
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
        <p className="undo-notice" role="status">
          <span>Deleted “{item.title ?? item.url}”.</span>
          <button type="button" onClick={() => void undoDelete()}>
            Undo
          </button>
          <a href="/deleted">Deleted items</a>
        </p>
      ) : (
        <div className={item.status === "ready" ? "reader-layout" : undefined}>
          <div className="reader-main">
            <header className="item-header">
              <h1>{heading}</h1>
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
                    Neither has a page that could not be read. */}
                {item.shelf === "reference" || failed ? null : (
                  <span data-testid="progress">{PROGRESS_LABEL[item.progress]}</span>
                )}
              </p>
              {report ? <SharedLine report={report} onStop={() => void stopSharing()} /> : null}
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
              <div className="failure item-failed">
                <p role="alert">
                  <strong>
                    {canOpenOriginal ? "Couldn't read this page." : "Couldn't read this file."}
                  </strong>{" "}
                  {item.error ?? ""}
                </p>
                <p className="failure-actions">
                  {/* Retry reads the address again, and an uploaded file has none. */}
                  {canOpenOriginal ? (
                    <button type="button" disabled={retrying} onClick={() => void retry()}>
                      Retry
                    </button>
                  ) : null}
                  {canOpenOriginal ? (
                    <a className="button" href={item.url} rel="noopener noreferrer" target="_blank">
                      Open original
                    </a>
                  ) : null}
                  {/* A page that cannot be read is what the admin can help with, once it is shared. */}
                  {report ? null : (
                    <button type="button" onClick={() => setReporting(true)}>
                      Report a problem…
                    </button>
                  )}
                  <button type="button" className="danger" onClick={() => void removeItem()}>
                    Delete
                  </button>
                </p>
                {keptAs?.for === itemId ? (
                  <p role="status">
                    This address is kept as another item, so nothing was read again here.{" "}
                    <a href={`/items/${encodeURIComponent(keptAs.id)}`}>Open that item</a>, and
                    delete this one if it is no longer needed.
                  </p>
                ) : null}
              </div>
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
              <p className="muted" role="status">
                Still processing…
              </p>
            ) : content === null && item.type !== "video" && item.type !== "audio" ? (
              <Loading rows={8} label="Loading the text…" />
            ) : null}
            <div ref={articleRef} data-testid="reader" />
            <RecordingMoves
              recordings={recordings}
              about={{ title: heading, artist: item.author ?? item.site ?? "" }}
            />
            {item.progress === "finished" && item.shelf !== "done" && item.shelf !== "reference" ? (
              <p className="undo-notice end-of-item" role="status">
                <span>You reached the end. Finished with it?</span>
                <button type="button" className="primary" onClick={() => void moveTo("done")}>
                  Done
                </button>
              </p>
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
              <ItemDetails api={api} item={item} onItem={setItem} marks={marksSection} />
            </aside>
          ) : highlights.length === 0 && notes.length === 0 ? null : (
            // A page that could not be read, or is not read yet, has no text to highlight: its
            // highlights and notes are shown only when it has some, from before a capture failed.
            marksSection
          )}
        </div>
      )}

      {selection && !selecting && settled && (
        <Popover
          anchor={byTouch ? AT_THE_BOTTOM : selectionAnchor}
          role="toolbar"
          label="Selection"
        >
          <button
            type="button"
            className="primary"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void highlightSelection(false)}
          >
            Highlight
          </button>
          <button
            type="button"
            aria-label="Highlight and add note"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void highlightSelection(true)}
          >
            Add note
          </button>
        </Popover>
      )}

      {imageTarget && (
        <Popover
          anchor={() => imageTarget.element.getBoundingClientRect()}
          role="toolbar"
          label="Image"
          takeFocus
          onDismiss={() => setImageTarget(null)}
        >
          <button type="button" className="primary" onClick={() => void captureImage(false)}>
            Capture image
          </button>
          <button type="button" onClick={() => void captureImage(true)}>
            Capture and add note
          </button>
          <button type="button" onClick={() => setImageTarget(null)}>
            Cancel
          </button>
        </Popover>
      )}

      {linkTarget && (
        <Popover
          anchor={() => linkTarget.element.getBoundingClientRect()}
          role="toolbar"
          label="Link"
          takeFocus
          onDismiss={() => setLinkTarget(null)}
        >
          <span className="popover-about" title={linkTarget.url}>
            {hostOf(linkTarget.url)}
          </span>
          {/* The button stays when the link is added, so the keyboard's focus stays in the panel. */}
          <button
            type="button"
            className="primary"
            aria-disabled={linkTarget.state === "saving" || linkTarget.state === "saved"}
            onClick={() => {
              if (linkTarget.state === "idle" || linkTarget.state === "failed") void saveLink();
            }}
          >
            <span aria-live="polite">
              {linkTarget.state === "saving"
                ? "Adding…"
                : linkTarget.state === "saved"
                  ? "Added to your Library"
                  : linkTarget.state === "failed"
                    ? "Try again"
                    : "Add to Library"}
            </span>
          </button>
          <a
            className="button"
            href={linkTarget.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setLinkTarget(null)}
          >
            Open in new tab
          </a>
          {linkTarget.state === "failed" ? <span role="alert">Could not add it.</span> : null}
        </Popover>
      )}

      {capturingRegion && (
        <p
          role="status"
          className="floating"
          style={{ bottom: "1.5rem", padding: "0.5rem 0.9rem" }}
        >
          Drag a rectangle on a page to capture it. Esc cancels.
        </p>
      )}

      {activeHighlight && (
        <Popover
          anchor={highlightAnchor}
          role="dialog"
          label="Highlight"
          takeFocus
          // A press elsewhere closes it, unless a note is being written in it.
          onDismiss={() => {
            if (!document.querySelector(".popover textarea")) setActive(null);
          }}
        >
          <div className="popover-body">
            {activeHighlight.capture ? (
              captureView(activeHighlight)
            ) : (
              // Shown only while the panel is not next to its mark (a PDF page that is not drawn,
              // a highlight that found no place in the text): the stylesheet hides it otherwise.
              <blockquote className="popover-quote">{activeHighlight.quote}</blockquote>
            )}
            {playButton(activeHighlight)}
            <NoteEditor
              key={activeHighlight.id}
              note={noteFor(activeHighlight.id)}
              startEditing={noteFirst === activeHighlight.id}
              label="Add note"
              onSave={(body) =>
                saveNote("highlight", activeHighlight.id, noteFor(activeHighlight.id), body)
              }
              onRemove={async () => {
                const note = noteFor(activeHighlight.id);
                if (note) await removeNote(note);
              }}
            />
            <button type="button" onClick={() => void removeHighlight(activeHighlight.id)}>
              {activeHighlight.capture ? "Delete capture" : "Delete highlight"}
            </button>
          </div>
        </Popover>
      )}
      {reporting ? (
        <ReportDialog
          api={api}
          itemId={itemId}
          onShared={shared}
          onClose={() => setReporting(false)}
        />
      ) : null}
    </article>
  );
}

/** The address's host, for items saved without a site name or title. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * Most pages open with their own title, which the reader already shows above the text: the
 * repeat is hidden, not removed, so highlight offsets into the text stay the same.
 */
export function hideRepeatedTitle(root: HTMLElement, title: string | null) {
  const first = root.querySelector(":scope h1, :scope h2");
  const norm = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();
  if (!first || !title || norm(first.textContent ?? "") !== norm(title)) return;
  // Only when nothing with text comes before it.
  const before = (root.textContent ?? "").indexOf(first.textContent ?? "");
  if ((root.textContent ?? "").slice(0, before).trim()) return;
  first.setAttribute("hidden", "");
}

/**
 * A saved YouTube page's content opens with the video's poster ("Watch on YouTube") and a line
 * naming its channel. The item page shows the player and the author above the content, so both
 * would be there twice: they are hidden, like a repeated title.
 */
export function hideVideoPoster(root: HTMLElement, item: Pick<Item, "type" | "url"> | null) {
  if (item?.type !== "video") return;
  let videoId: string | null = null;
  try {
    videoId = youtubeVideoId(new URL(item.url));
  } catch {
    return;
  }
  if (!videoId) return;
  const poster = root.querySelector<HTMLElement>(":scope > figure.reader-image");
  const image = poster?.querySelector("img");
  if (!poster || !image?.getAttribute("src")?.includes(`/vi/${videoId}/`)) return;
  poster.setAttribute("hidden", "");
  const byline = poster.nextElementSibling;
  if (byline?.tagName === "P" && /^Video by /.test(byline.textContent ?? ""))
    byline.setAttribute("hidden", "");
}
