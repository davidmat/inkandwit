/**
 * The item's details as they open and close: a column beside the text on a wide screen, a sheet
 * over it on a narrower one.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { isEscape } from "./keys";
import { useModalLayer } from "./layer";
import { detailsAsSheet, readDetailsOpen, storeDetailsOpen } from "./Reading";
import { useMedia } from "./use-media";

export function useDetails() {
  /** Details (summary, Topics, highlights, links) are shown only when asked for: text first. */
  const [detailsOpen, setDetailsOpen] = useState(readDetailsOpen);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const railRef = useRef<HTMLElement>(null);
  // As a sheet the details lie over the text and its bar, which are out of reach behind it (#865).
  const sheet = useMedia("(max-width: 1279px)");
  useModalLayer(railRef, detailsOpen && sheet, ".reader-page");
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
      if (!isEscape(event) || !detailsAsSheet() || document.querySelector(".popover")) return;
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
  return { detailsOpen, setDetailsOpen, showDetails, detailsButton, railRef };
}

/** How long the details have to settle around a row that was gone to, as their parts arrive. */
const SETTLES_MS = 4000;

/** Brings a row of the details to their middle, and keeps it there while what is above it loads. */
export function keepInSight(row: HTMLElement | null, details: HTMLElement | null) {
  if (!row || !details) return;
  const show = () => row.scrollIntoView({ block: "center" });
  details.focus({ preventScroll: true });
  show();
  const about = details.querySelector(".item-details");
  if (!about || typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(show);
  observer.observe(about);
  const stop = () => observer.disconnect();
  for (const hand of ["wheel", "touchstart", "pointerdown", "keydown"])
    window.addEventListener(hand, stop, { once: true, passive: true });
  setTimeout(stop, SETTLES_MS);
}
