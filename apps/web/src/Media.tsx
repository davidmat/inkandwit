import {
  FRAME_REFERRER,
  formatTime,
  frameSays,
  hearPlayer,
  type LongRecording,
  playFrameFrom,
  safeMediaSrc,
  vimeoFrame,
} from "@library/reader";
import type { Item, ItemMedia, MediaPlayer } from "@library/schema";
import { platformVideo, platformVideoPage } from "@library/schema/urls";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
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
        referrerPolicy={FRAME_REFERRER}
        allowFullScreen
      />
    </div>
  );
}

/** Vimeo's embedded player, from the second the page was opened at (decision 1894). */
function VimeoPlayer({
  src,
  frameRef,
  startAt,
}: {
  src: string;
  frameRef: React.RefObject<HTMLIFrameElement | null>;
  startAt: number | null;
}) {
  const video = platformVideo(src);
  if (!video) return null;
  return (
    <div className="video-frame">
      <iframe
        ref={frameRef}
        title="Video player"
        src={vimeoFrame(video, startAt ?? 0)}
        allow="autoplay; encrypted-media; picture-in-picture"
        referrerPolicy={FRAME_REFERRER}
        allowFullScreen
      />
    </div>
  );
}

/** What stands where nothing plays: a sentence, and the way to the page the item was saved from. */
function NotPlayed({ item }: { item: Item }) {
  const page = safeMediaSrc(item.url);
  return (
    <p className="media-not-played" role="status">
      {`This ${item.type === "audio" ? "recording" : "video"} cannot be played here.`}
      {page ? (
        <>
          {" "}
          <a href={page} target="_blank" rel="noopener noreferrer">
            {`Open it at ${new URL(page).hostname.replace(/^www\./, "")}`}
          </a>
          .
        </>
      ) : null}
    </p>
  );
}

/** Speeds a recording can play at; the choice is kept per browser (decision 852). */
export const RATES = [0.8, 1, 1.2, 1.5, 1.75, 2] as const;
const RATE_KEY = "library:playback-rate";

function keptRate(): number {
  try {
    const kept = Number(localStorage.getItem(RATE_KEY));
    return (RATES as readonly number[]).includes(kept) ? kept : 1;
  } catch {
    return 1;
  }
}

/**
 * Whether a file is the API's own copy, which needs the session cookie: a media element sends it
 * only when asked to, and asking makes the request a CORS one, which a podcast's host refuses
 * (decision 852). So an episode's own address plays without it.
 */
export function isOwnCopy(src: string): boolean {
  try {
    return /^\/items\/[^/]+\/file$/.test(new URL(src).pathname);
  } catch {
    return false;
  }
}

/** The media element that has the lock screen's controls, if one does. */
let sessionOwner: HTMLMediaElement | null = null;

/**
 * Back 15 seconds, on 30, and the speed, for a recording or a video file (decision 852), and the
 * same moves from a phone's lock screen and headphones (the Media Session API). It keeps no place:
 * a saved item's player does that, and an entry in Feeds plays with these alone (decision
 * 915). `about` names what plays on the lock screen.
 */
export function PlayerControls({
  mediaRef,
  about,
}: {
  mediaRef: React.RefObject<HTMLMediaElement | null>;
  about: { title: string; artist: string };
}) {
  const [rate, setRate] = useState(keptRate);
  const skip = useCallback(
    (by: number) => {
      const media = mediaRef.current;
      if (!media) return;
      const end = Number.isFinite(media.duration) ? media.duration : Number.POSITIVE_INFINITY;
      media.currentTime = Math.max(0, Math.min(end, media.currentTime + by));
    },
    [mediaRef],
  );
  useEffect(() => {
    const media = mediaRef.current;
    if (!media) return;
    media.playbackRate = rate;
    // A new file starts at the default speed; the kept one is set again once it can play.
    const again = () => {
      media.playbackRate = rate;
    };
    media.addEventListener("loadedmetadata", again);
    return () => media.removeEventListener("loadedmetadata", again);
  }, [mediaRef, rate]);
  useEffect(() => {
    const media = mediaRef.current;
    const session = typeof navigator === "undefined" ? undefined : navigator.mediaSession;
    if (!media || !session || typeof MediaMetadata === "undefined") return;
    const handlers: [MediaSessionAction, MediaSessionActionHandler | null][] = [
      ["seekbackward", (d) => skip(-(d.seekOffset ?? 15))],
      ["seekforward", (d) => skip(d.seekOffset ?? 30)],
    ];
    const setHandlers = (to: "set" | "clear") => {
      for (const [action, handler] of handlers) {
        try {
          session.setActionHandler(action, to === "set" ? handler : null);
        } catch {
          // A browser that does not know the action.
        }
      }
    };
    // The lock screen has one set of controls for the page. An entry can carry several players,
    // so the one that plays takes them, and gives them back only if it still has them.
    const claim = () => {
      sessionOwner = media;
      session.metadata = new MediaMetadata({ title: about.title, artist: about.artist });
      setHandlers("set");
    };
    media.addEventListener("play", claim);
    if (!media.paused || sessionOwner === null) claim();
    return () => {
      media.removeEventListener("play", claim);
      if (sessionOwner !== media) return;
      sessionOwner = null;
      setHandlers("clear");
      session.metadata = null;
    };
  }, [mediaRef, about.title, about.artist, skip]);
  return (
    <div className="player-controls">
      <button type="button" className="small" onClick={() => skip(-15)}>
        Back 15 s
      </button>
      <button type="button" className="small" onClick={() => skip(30)}>
        On 30 s
      </button>
      <label>
        <span>Speed</span>{" "}
        <select
          value={rate}
          onChange={(e) => {
            const next = Number(e.target.value);
            setRate(next);
            try {
              localStorage.setItem(RATE_KEY, String(next));
            } catch {}
          }}
        >
          {RATES.map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

/**
 * The app's moves for the long recordings in a text (decision 1056), each in the room the reader
 * keeps for them under its player. `about` is what they are in: its title, and who made it.
 */
export function RecordingMoves({
  recordings,
  about,
}: {
  recordings: LongRecording[];
  about: { title: string; artist: string };
}) {
  return recordings.map((recording) =>
    createPortal(
      <MovesOf
        audio={recording.audio}
        about={{ ...about, title: recording.title || about.title }}
      />,
      recording.room,
    ),
  );
}

function MovesOf({
  audio,
  about,
}: {
  audio: HTMLAudioElement;
  about: { title: string; artist: string };
}) {
  const mediaRef = useMemo(() => ({ current: audio }), [audio]);
  return <PlayerControls mediaRef={mediaRef} about={about} />;
}

function FilePlayer({
  player,
  mediaRef,
  onFailed,
}: {
  player: Extract<MediaPlayer, { kind: "audio" | "video" }>;
  mediaRef: React.RefObject<HTMLMediaElement | null>;
  /** The file did not load at all. One that breaks off while it plays keeps its player. */
  onFailed: () => void;
}) {
  const failed = (event: React.SyntheticEvent<HTMLMediaElement>) => {
    if (event.currentTarget.readyState === 0) onFailed();
  };
  // The API's copy needs the session cookie, which media elements send only when asked to.
  const credentials = isOwnCopy(player.src) ? "use-credentials" : undefined;
  return player.kind === "audio" ? (
    // biome-ignore lint/a11y/useMediaCaption: the transcript is shown beside the player
    <audio
      ref={mediaRef as React.RefObject<HTMLAudioElement>}
      controls
      preload="metadata"
      crossOrigin={credentials}
      src={player.src}
      onError={failed}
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
      onError={failed}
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
    /** Where playback is, in seconds, how long the media is, and whether it stopped there. */
    onPosition?: (seconds: number, duration: number, stopped?: boolean) => void;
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
  /** The last position a platform's player reported. */
  const framePosition = useRef(startAt ?? 0);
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

  // A YouTube or Vimeo video's player is known from the item's address, so it is drawn at once instead of
  // after the media request: nothing below it moves, and a time can be played straight away.
  const fromAddress = useMemo<MediaPlayer | null>(() => {
    if (item.type !== "video") return null;
    const video = platformVideo(item.url);
    if (!video) return null;
    return video.platform === "youtube"
      ? { kind: "youtube", videoId: video.id }
      : { kind: "vimeo", src: platformVideoPage(video) };
  }, [item.type, item.url]);
  const loadedPlayer = media?.player ?? null;
  /** The address of a file that did not load: nothing of its player is drawn any more. */
  const [failed, setFailed] = useState<string | null>(null);
  const player = useMemo(() => {
    const framed = !loadedPlayer || loadedPlayer.kind === fromAddress?.kind;
    const chosen = (framed ? fromAddress : null) ?? loadedPlayer;
    return chosen && "src" in chosen && chosen.src === failed ? null : chosen;
  }, [fromAddress, loadedPlayer, failed]);
  const youtubeId = player?.kind === "youtube" ? player.videoId : null;
  const vimeoSrc = player?.kind === "vimeo" ? player.src : null;
  const inFrame = youtubeId !== null || vimeoSrc !== null;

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
    if (!onPosition || !player || inFrame) return;
    const element = mediaRef.current;
    if (!element) return;
    const report = () => onPosition(element.currentTime, element.duration);
    const stopped = () => onPosition(element.currentTime, element.duration, true);
    element.addEventListener("timeupdate", report);
    element.addEventListener("pause", stopped);
    return () => {
      element.removeEventListener("timeupdate", report);
      element.removeEventListener("pause", stopped);
    };
  }, [onPosition, player, inFrame]);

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
        framePosition.current = message.info.currentTime;
        reportPosition.current?.(message.info.currentTime, duration);
      }
      // Paused, or played to its end.
      if (message.info.playerState === 2 || message.info.playerState === 0)
        reportPosition.current?.(framePosition.current, duration, true);
    };
    window.addEventListener("message", onMessage);
    listen();
    return () => {
      clearInterval(calling);
      window.removeEventListener("message", onMessage);
    };
  }, [youtubeId, playFrom]);

  // Vimeo's player says where it is in the same way, in words of its own (`frameSays`).
  useEffect(() => {
    const frame = frameRef.current;
    if (!vimeoSrc || !frame) return;
    const stop = hearPlayer(frame);
    let duration = 0;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow) return;
      if (pendingSeek.current !== null) {
        playFrameFrom(frame, pendingSeek.current);
        pendingSeek.current = null;
      }
      const says = frameSays(event.data);
      if (!says) return;
      duration = says.duration ?? duration;
      if (says.at !== null) framePosition.current = says.at;
      if (says.at !== null || says.stopped)
        reportPosition.current?.(framePosition.current, duration, says.stopped);
    };
    window.addEventListener("message", onMessage);
    return () => {
      stop();
      window.removeEventListener("message", onMessage);
    };
  }, [vimeoSrc]);

  const seek = useCallback(
    (seconds: number) => {
      const frame = frameRef.current;
      if (player?.kind === "vimeo" && frame) {
        framePosition.current = seconds;
        if (frame.dataset.heard !== undefined) playFrameFrom(frame, seconds);
        else pendingSeek.current = seconds;
        frame.scrollIntoView?.({ block: "nearest" });
      } else if (player?.kind === "youtube") {
        framePosition.current = seconds;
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: another player is another element
  useEffect(() => {
    const element = mediaRef.current;
    if (!element || startAt === null || inFrame) return;
    const start = () => {
      element.currentTime = startAt;
    };
    if (element.readyState >= 1) start();
    else element.addEventListener("loadedmetadata", start, { once: true });
    return () => element.removeEventListener("loadedmetadata", start);
  }, [player, startAt, inFrame]);

  const position = useCallback(
    () => (inFrame ? framePosition.current : (mediaRef.current?.currentTime ?? 0)),
    [inFrame],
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
  // Where none can be made, none is offered, and a try of before says nothing (decision 1894).
  const offered =
    transcript !== null &&
    (transcript.possible !== false || ["done", "pending"].includes(transcript.status));
  const nothingPlays = !player && media !== null && item.status === "ready";
  // The player, with the button that captures what it shows, stays in reach while the transcript
  // scrolls; what is read about the video (how its transcript was made, what it shows) follows it
  // in the page and scrolls with the text (decision 836).
  return (
    <>
      {player ? (
        <div className="reader-media">
          {player.kind === "youtube" ? (
            <YouTubePlayer videoId={player.videoId} frameRef={frameRef} startAt={startAt} />
          ) : player.kind === "vimeo" ? (
            <VimeoPlayer src={player.src} frameRef={frameRef} startAt={startAt} />
          ) : (
            <>
              <FilePlayer
                key={player.src}
                player={player}
                mediaRef={mediaRef}
                onFailed={() => setFailed(player.src)}
              />
              <PlayerControls
                mediaRef={mediaRef}
                about={{ title: item.title ?? item.url, artist: item.author ?? item.site ?? "" }}
              />
            </>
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
        {nothingPlays ? <NotPlayed item={item} /> : null}
        {transcript && offered ? (
          <p data-testid="transcript-status">
            {transcript.status === "done"
              ? transcript.source === "page"
                ? "The transcript is the page's own text, below."
                : transcript.partial
                  ? `Part of this transcript could not be read: the model's answer broke off, and lines may be missing.${transcript.error ? ` Making it again failed: ${transcript.error.replace(/\.$/, "")}.` : ""}`
                  : `Transcript ${transcript.source === "captions" ? "from the platform's captions" : "made by a model"}. Press a passage to play from there.`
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
            {transcript.status === "done" && transcript.partial && (
              <button type="button" onClick={() => void ask(() => api.requestTranscript(item.id))}>
                Make it again
              </button>
            )}
          </p>
        ) : null}
        {player?.kind === "youtube" && visual && (
          <div>
            <h2>What the video shows</h2>
            {/* Scenes kept while a partial pass runs again stay in view (#519). */}
            {visual.scenes.length > 0 &&
            (visual.status === "done" || visual.status === "pending") ? (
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
            ) : visual.status === "done" ? (
              <p>The visual pass found nothing beyond what is said.</p>
            ) : null}
            {visual.status === "done" && visual.partial && (
              <p data-testid="visual-partial">
                {`Part of what the video shows could not be read: the model's answer broke off, and scenes may be missing.${visual.error ? ` Running it again failed: ${visual.error.replace(/\.$/, "")}.` : ""}`}{" "}
                <button
                  type="button"
                  onClick={() => void ask(() => api.requestVisualPass(item.id))}
                >
                  Run it again
                </button>
              </p>
            )}
            {visual.status === "done" ? null : visual.status === "pending" ? (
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
