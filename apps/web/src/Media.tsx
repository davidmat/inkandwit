import { formatTime } from "@library/reader";
import type { Item, ItemMedia, MediaPlayer } from "@library/schema";
import { youtubeVideoId } from "@library/schema/urls";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Api } from "./api";

/** Plays an item's media from a time: the item page calls it for passages and highlights. */
export interface MediaHandle {
  seek(seconds: number): void;
  /** Where playback is now, in seconds. */
  position(): number;
  /**
   * The frame on screen as a picture, for a video file the API serves: the page draws it. Null
   * for a YouTube player, which is not the page's to read: such a moment keeps its time, its
   * transcript and a description, and no picture (decision 421).
   */
  frame(): Promise<{ mediaType: "image/png"; data: string } | null>;
}

/** How often YouTube's player is told the page listens, until it answers. */
export const YOUTUBE_LISTEN_MS = 250;
/** For half a minute. */
const YOUTUBE_LISTEN_TRIES = 120;

/** How often the media panel refreshes while a transcript or visual pass is under way. */
export const MEDIA_POLL_MS = 3000;

/** YouTube's embedded player, seeked through its postMessage interface (no script to load). */
export function YouTubePlayer({
  videoId,
  frameRef,
  startAt,
}: {
  videoId: string;
  frameRef: React.RefObject<HTMLIFrameElement | null>;
  startAt: number | null;
}) {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return (
    <div className="video-frame">
      <iframe
        ref={frameRef}
        title="Video player"
        src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?enablejsapi=1&origin=${encodeURIComponent(origin)}${startAt !== null ? `&start=${Math.floor(startAt)}` : ""}`}
        allow="autoplay; encrypted-media; picture-in-picture"
        allowFullScreen
      />
    </div>
  );
}

function FilePlayer({
  player,
  mediaRef,
}: {
  player: Extract<MediaPlayer, { kind: "audio" | "video" }>;
  mediaRef: React.RefObject<HTMLMediaElement | null>;
}) {
  // The API's copy needs the session cookie, which media elements send only when asked to.
  const credentials = player.src.startsWith("http") ? "use-credentials" : undefined;
  return player.kind === "audio" ? (
    // biome-ignore lint/a11y/useMediaCaption: the transcript is shown beside the player
    <audio
      ref={mediaRef as React.RefObject<HTMLAudioElement>}
      controls
      preload="metadata"
      crossOrigin={credentials}
      src={player.src}
      style={{ width: "100%" }}
      aria-label="Audio player"
    />
  ) : (
    // biome-ignore lint/a11y/useMediaCaption: the transcript is shown beside the player
    <video
      ref={mediaRef as React.RefObject<HTMLVideoElement>}
      controls
      preload="metadata"
      crossOrigin={credentials}
      src={player.src}
      style={{ width: "100%" }}
      aria-label="Video player"
    />
  );
}

/**
 * The player of a video or audio item, the transcript's state and the visual pass. The transcript
 * itself is in the item's content, in the reading view below.
 */
export const MediaPanel = forwardRef<
  MediaHandle,
  {
    api: Api;
    item: Item;
    onTranscript?: () => void;
    /** Where playback is, in seconds, and how long the media is: the item's progress. */
    onPosition?: (seconds: number, duration: number) => void;
    /** Opens the player at this second (a video moment's link, `?t=`). */
    startAt?: number | null;
    /** Captures the moment on screen (videos only; decision 217). */
    onCaptureMoment?: () => void | Promise<void>;
  }
>(function MediaPanel(
  { api, item, onTranscript, onPosition, startAt = null, onCaptureMoment },
  ref,
) {
  const [media, setMedia] = useState<ItemMedia | null>(null);
  const [error, setError] = useState<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  /** The last position YouTube's player reported. */
  const youtubePosition = useRef(startAt ?? 0);
  /** Whether YouTube's player has answered, and a seek asked for before it had. */
  const [capturing, setCapturing] = useState(false);
  const youtubeReady = useRef(false);
  const pendingSeek = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      setMedia(await api.media(item.id));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [api, item.id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Refresh while work is under way; reload the content once a transcript arrives.
  const pending = media?.transcript.status === "pending" || media?.visual.status === "pending";
  const transcriptDone = media?.transcript.status === "done";
  const sawPending = useRef(false);
  useEffect(() => {
    if (media?.transcript.status === "pending") sawPending.current = true;
    if (transcriptDone && sawPending.current) {
      sawPending.current = false;
      onTranscript?.();
    }
  }, [media?.transcript.status, transcriptDone, onTranscript]);
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => void load(), MEDIA_POLL_MS);
    return () => clearInterval(timer);
  }, [pending, load]);

  // A YouTube video's player is known from the item's address, so it is drawn at once instead of
  // after the media request: nothing below it moves, and a time can be played straight away.
  const fromAddress = useMemo<MediaPlayer | null>(() => {
    if (item.type !== "video") return null;
    try {
      const videoId = youtubeVideoId(new URL(item.url));
      return videoId ? { kind: "youtube", videoId } : null;
    } catch {
      return null;
    }
  }, [item.type, item.url]);
  const loadedPlayer = media?.player ?? null;
  const player = useMemo(
    () => (loadedPlayer?.kind === "youtube" || !loadedPlayer ? fromAddress : null) ?? loadedPlayer,
    [fromAddress, loadedPlayer],
  );
  const youtubeId = player?.kind === "youtube" ? player.videoId : null;

  const command = useCallback((func: string, args: unknown[]) => {
    frameRef.current?.contentWindow?.postMessage(
      JSON.stringify({ event: "command", func, args }),
      "*",
    );
  }, []);
  const playFrom = useCallback(
    (seconds: number) => {
      command("seekTo", [seconds, true]);
      command("playVideo", []);
    },
    [command],
  );

  // Report the playback position of a file from its media element.
  useEffect(() => {
    if (!onPosition || !player || player.kind === "youtube") return;
    const element = mediaRef.current;
    if (!element) return;
    const report = () => onPosition(element.currentTime, element.duration);
    element.addEventListener("timeupdate", report);
    element.addEventListener("pause", report);
    return () => {
      element.removeEventListener("timeupdate", report);
      element.removeEventListener("pause", report);
    };
  }, [onPosition, player]);

  // YouTube's player posts its state once it is told someone is listening. It takes a moment to
  // start, so it is told again until it answers; a seek asked for before then is kept and played
  // when it does (a pill clicked while the player loads must not be lost).
  const reportPosition = useRef(onPosition);
  reportPosition.current = onPosition;
  useEffect(() => {
    if (!youtubeId) return;
    youtubeReady.current = false;
    let duration = 0;
    const listen = () =>
      frameRef.current?.contentWindow?.postMessage(JSON.stringify({ event: "listening" }), "*");
    // A player that never answers (blocked, offline, embedding turned off) is not called for ever.
    let calls = 0;
    const calling = setInterval(() => {
      if (++calls >= YOUTUBE_LISTEN_TRIES) clearInterval(calling);
      listen();
    }, YOUTUBE_LISTEN_MS);
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow || typeof event.data !== "string")
        return;
      let message: {
        event?: string;
        info?: { currentTime?: number; duration?: number; playerState?: number } | null;
      };
      try {
        message = JSON.parse(event.data);
      } catch {
        return; // Not a message from the player.
      }
      if (!youtubeReady.current) {
        youtubeReady.current = true;
        clearInterval(calling);
        if (pendingSeek.current !== null) {
          playFrom(pendingSeek.current);
          pendingSeek.current = null;
        }
      }
      if (message.event !== "infoDelivery" || !message.info) return;
      if (typeof message.info.duration === "number") duration = message.info.duration;
      if (typeof message.info.currentTime === "number") {
        youtubePosition.current = message.info.currentTime;
        reportPosition.current?.(message.info.currentTime, duration);
      }
    };
    window.addEventListener("message", onMessage);
    listen();
    return () => {
      clearInterval(calling);
      window.removeEventListener("message", onMessage);
    };
  }, [youtubeId, playFrom]);

  const seek = useCallback(
    (seconds: number) => {
      if (player?.kind === "youtube") {
        youtubePosition.current = seconds;
        if (youtubeReady.current) playFrom(seconds);
        else pendingSeek.current = seconds;
        frameRef.current?.scrollIntoView?.({ block: "nearest" });
      } else if (mediaRef.current) {
        mediaRef.current.currentTime = seconds;
        void mediaRef.current.play?.()?.catch(() => {});
        mediaRef.current.scrollIntoView?.({ block: "nearest" });
      }
    },
    [player, playFrom],
  );
  // A file opened at a time starts there once its metadata is in.
  useEffect(() => {
    const element = mediaRef.current;
    if (!element || startAt === null || player?.kind === "youtube") return;
    const start = () => {
      element.currentTime = startAt;
    };
    if (element.readyState >= 1) start();
    else element.addEventListener("loadedmetadata", start, { once: true });
    return () => element.removeEventListener("loadedmetadata", start);
  }, [player, startAt]);

  const position = useCallback(
    () =>
      player?.kind === "youtube" ? youtubePosition.current : (mediaRef.current?.currentTime ?? 0),
    [player],
  );
  const fileFrame = useCallback(async () => {
    const video = mediaRef.current;
    if (player?.kind !== "video" || !(video instanceof HTMLVideoElement) || !video.videoWidth)
      return null;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext("2d")?.drawImage(video, 0, 0);
      // Throws when the video came from elsewhere without permission to read it.
      const url = canvas.toDataURL("image/png");
      return { mediaType: "image/png" as const, data: url.slice(url.indexOf(",") + 1) };
    } catch {
      return null;
    }
  }, [player]);
  useImperativeHandle(ref, () => ({ seek, position, frame: fileFrame }), [
    seek,
    position,
    fileFrame,
  ]);

  async function ask(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!media && !player) return error ? <p role="alert">{error}</p> : null;
  const transcript = media?.transcript ?? null;
  const visual = media?.visual ?? null;
  // The player, with the button that captures what it shows, stays in reach while the transcript
  // scrolls; what is read about the video (how its transcript was made, what it shows) follows it
  // in the page and scrolls with the text (decision 836).
  return (
    <>
      {player ? (
        <div className="reader-media">
          {player.kind === "youtube" ? (
            <YouTubePlayer videoId={player.videoId} frameRef={frameRef} startAt={startAt} />
          ) : (
            <FilePlayer player={player} mediaRef={mediaRef} />
          )}
          {player.kind !== "audio" && onCaptureMoment ? (
            <p className="capture-actions">
              <button
                type="button"
                aria-disabled={capturing}
                onClick={() => {
                  // One at a time.
                  if (capturing) return;
                  setCapturing(true);
                  void Promise.resolve(onCaptureMoment()).finally(() => setCapturing(false));
                }}
              >
                {capturing ? "Capturing…" : "Capture this moment"}
              </button>
            </p>
          ) : null}
        </div>
      ) : null}
      <section aria-label="Media" className="media-notes">
        {transcript ? (
          <p data-testid="transcript-status">
            {transcript.status === "done"
              ? transcript.source === "page"
                ? "The transcript is the page's own text, below."
                : `Transcript ${transcript.source === "captions" ? "from the platform's captions" : "made by a model"}. Click a passage to play from there.`
              : transcript.status === "pending"
                ? "Making the transcript…"
                : transcript.status === "failed"
                  ? // A reason that is a sentence already ends itself (a library with no room).
                    `No transcript: ${(transcript.error ?? "it could not be made").replace(/\.$/, "")}.`
                  : "No transcript yet."}{" "}
            {(transcript.status === "failed" || transcript.status === "none") && (
              <button type="button" onClick={() => void ask(() => api.requestTranscript(item.id))}>
                Get transcript
              </button>
            )}
          </p>
        ) : null}
        {player?.kind === "youtube" && visual && (
          <div>
            <h2>What the video shows</h2>
            {visual.status === "done" ? (
              visual.scenes.length ? (
                <ol aria-label="Visual notes" className="visual-notes">
                  {visual.scenes.map((scene) => (
                    <li key={`${scene.start}-${scene.text.slice(0, 20)}`}>
                      <button
                        type="button"
                        aria-label={`Play from ${formatTime(scene.start)}`}
                        onClick={() => seek(scene.start)}
                      >
                        {formatTime(scene.start)}
                      </button>
                      <span>{scene.text}</span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p>The visual pass found nothing beyond what is said.</p>
              )
            ) : visual.status === "pending" ? (
              <p>Watching the video…</p>
            ) : (
              <p>
                {visual.status === "failed" ? `The visual pass failed: ${visual.error ?? ""} ` : ""}
                <button
                  type="button"
                  onClick={() => void ask(() => api.requestVisualPass(item.id))}
                >
                  Run visual pass
                </button>
              </p>
            )}
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
    </>
  );
});
