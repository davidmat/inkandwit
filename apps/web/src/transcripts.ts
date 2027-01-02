/**
 * How the transcripts of the players in a text stand (docs/mixed-media.md, step 2): said under each
 * player, and looked at again while one is being made. Read offline nothing is said.
 */
import { ReaderView } from "@library/reader";
import type { BlockTranscript } from "@library/schema";
import { type RefObject, useEffect, useRef } from "react";
import type { Api } from "./api";
import { MEDIA_POLL_MS } from "./Media";
import type { View } from "./reading-place";

export function useTranscripts({
  api,
  itemId,
  viewRef,
  drawn,
  reload,
  fail,
}: {
  api: Api;
  itemId: string;
  viewRef: RefObject<View | null>;
  /** Changes when the text is drawn anew: a new draw has no states yet. */
  drawn: unknown;
  /** Reads the text again: a transcript arrived. */
  reload: () => Promise<unknown>;
  fail: (e: unknown) => void;
}): RefObject<(src: string) => void> {
  const ask = useRef<(src: string) => void>(() => {});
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
        if (arrived.length) await reload();
        if (cancelled) return;
        show(body);
      } catch {
        if (cancelled) return;
      }
      clearTimeout(timer);
      if (states.some(({ status }) => status === "pending"))
        timer = setTimeout(() => void look(), MEDIA_POLL_MS);
    };
    ask.current = (src) => {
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
      ask.current = () => {};
    };
  }, [api, itemId, viewRef, drawn, reload, fail]);
  return ask;
}
