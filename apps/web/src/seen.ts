/**
 * A card is new until the owner has seen it (#367, decision 823). A new card of the board that
 * has been on screen for a moment is reported to the API as seen: the cards seen together go in
 * one call, and the sidebar's count follows. The board itself is left as it was drawn, so the
 * dots that say what is new stay where the owner is reading; the next reading of the board has
 * them gone.
 */
import { type RefObject, useEffect, useRef } from "react";
import type { Api } from "./api";
import { cardsChanged } from "./events";

/** How long a card is on screen before it counts as seen. */
export const SEEN_AFTER_MS = 1500;
/** How long cards that were seen wait for one another, so they are reported in one call. */
export const TOGETHER_MS = 250;
/** The most ids one call takes (`CardsSeen` in the schema). */
const AT_ONCE = 50;
/** Asked about every twentieth of a card, so a card several windows tall is still measured. */
const STEPS = Array.from({ length: 21 }, (_, i) => i / 20);

/** Half of the card is on screen, or it fills half of the window (a card taller than a phone). */
function onScreen(entry: IntersectionObserverEntry): boolean {
  if (!entry.isIntersecting) return false;
  const windowHeight = entry.rootBounds?.height ?? window.innerHeight;
  return entry.intersectionRatio >= 0.5 || entry.intersectionRect.height >= windowHeight / 2;
}

/**
 * Reports the board's new cards as seen. `board` holds the cards, each an element with its id in
 * `data-card`; `fresh` is the ids of the new ones, or null where nothing is reported (the card
 * history). Nothing counts while the window is hidden. A report that fails (offline) is sent
 * again with the next card seen, when the window is looked at again, or on the way out.
 */
export function useCardsSeen(
  api: Pick<Api, "markCardsSeen">,
  board: RefObject<HTMLElement | null>,
  fresh: string[] | null,
): void {
  // Cards reported once are not reported again when more of the board is loaded.
  const told = useRef(new Set<string>());
  const key = fresh?.join(" ") ?? "";
  useEffect(() => {
    const root = board.current;
    if (!root || !key || typeof IntersectionObserver === "undefined") return;
    const ids = new Set(key.split(" ").filter((id) => !told.current.has(id)));
    if (!ids.size) return;
    const elements = new Map<string, Element>();
    const inView = new Set<string>();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const waiting = new Set<string>();
    let flush: ReturnType<typeof setTimeout> | undefined;
    let sending = false;

    const report = async (batch: string[]) => {
      const { seen } = await api.markCardsSeen(batch);
      for (const id of batch) {
        waiting.delete(id);
        told.current.add(id);
      }
      if (seen) cardsChanged();
    };
    const send = async () => {
      flush = undefined;
      if (sending || !waiting.size) return;
      sending = true;
      try {
        await report([...waiting].slice(0, AT_ONCE));
        if (waiting.size) soon();
      } catch {
        // Not taken (offline, or no answer): they wait, and go with the next report.
      } finally {
        sending = false;
      }
    };
    const soon = () => {
      flush ??= setTimeout(() => void send(), TOGETHER_MS);
    };
    const visible = () => document.visibilityState === "visible";
    const saw = (id: string) => {
      timers.delete(id);
      if (!visible()) return;
      const element = elements.get(id);
      if (element) observer.unobserve(element);
      inView.delete(id);
      ids.delete(id);
      waiting.add(id);
      soon();
    };
    const arm = () => {
      if (!visible()) return;
      for (const id of inView)
        if (!timers.has(id))
          timers.set(
            id,
            setTimeout(() => saw(id), SEEN_AFTER_MS),
          );
    };
    const disarm = (id: string) => {
      clearTimeout(timers.get(id));
      timers.delete(id);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.card;
          if (!id || !ids.has(id)) continue;
          if (onScreen(entry)) inView.add(id);
          else {
            inView.delete(id);
            disarm(id);
          }
        }
        arm();
      },
      { threshold: STEPS },
    );
    for (const element of root.querySelectorAll<HTMLElement>("[data-card]")) {
      const id = element.dataset.card;
      if (!id || !ids.has(id)) continue;
      elements.set(id, element);
      observer.observe(element);
    }
    const looked = () => {
      if (visible()) {
        arm();
        if (waiting.size) soon();
      } else for (const id of [...timers.keys()]) disarm(id);
    };
    document.addEventListener("visibilitychange", looked);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", looked);
      for (const timer of timers.values()) clearTimeout(timer);
      clearTimeout(flush);
      // What was seen and not yet said is said on the way out.
      if (waiting.size && !sending) report([...waiting].slice(0, AT_ONCE)).catch(() => {});
    };
  }, [api, board, key]);
}
