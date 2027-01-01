/**
 * A small panel shown next to what it is about (a selection, a highlight, a link, an image), so
 * the owner does not have to travel to the bottom of the window to act on it. It stays inside the
 * viewport, follows scrolling, and falls back to the bottom centre when its anchor has no place
 * on screen (a highlight on a PDF page that is not drawn, for instance).
 */
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { isEscape } from "./keys";

/** The gap between the anchor and the panel, and between the panel and the window's edge. */
const GAP = 8;

export type Anchor = () => DOMRect | null;

/**
 * Where a panel of this size goes for this anchor: below it when it fits, else above. `left` is
 * where the page begins: beside the sidebar the panel keeps clear of it, as it does of the
 * window's edge, since the sidebar is drawn over whatever slides under it.
 */
export function place(
  anchor: Pick<DOMRect, "top" | "bottom" | "left" | "width">,
  size: { width: number; height: number },
  viewport: { width: number; height: number; left?: number },
): { top: number; left: number } {
  const left = Math.max(
    (viewport.left ?? 0) + GAP,
    Math.min(anchor.left + anchor.width / 2 - size.width / 2, viewport.width - size.width - GAP),
  );
  const below = anchor.bottom + GAP;
  const above = anchor.top - size.height - GAP;
  const top = below + size.height <= viewport.height - GAP ? below : above >= GAP ? above : below;
  // An anchor taller than the window, or partly outside it: keep the panel in sight.
  return { top: Math.max(GAP, Math.min(top, viewport.height - size.height - GAP)), left };
}

export function Popover({
  anchor,
  role,
  label,
  onDismiss,
  takeFocus = false,
  children,
}: {
  /** The rectangle to sit next to, in viewport coordinates; null puts the panel at the bottom. */
  anchor: Anchor;
  role: "toolbar" | "dialog";
  label: string;
  /** Called on Escape and on a press outside the panel. */
  onDismiss?: () => void;
  /**
   * Moves keyboard focus to the panel's first control when it opens, and back to where it was
   * when it closes: the panel is at the end of the page in tab order, far from what it is about.
   * Not for a selection's buttons, which must not take the selection away.
   */
  takeFocus?: boolean;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;

  // Placing the panel again after each render keeps it on an anchor that moved; the listeners
  // below are set up once and call the latest placement.
  const place_ = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    place_.current = () => {
      const element = panel.current;
      const rect = anchorRef.current();
      if (!element || !rect || (rect.width === 0 && rect.height === 0)) return setPosition(null);
      // On a phone the tab bar covers the bottom of the window.
      const bar = document.querySelector<HTMLElement>(".tabbar");
      const covered = bar?.offsetHeight ? window.innerHeight - bar.getBoundingClientRect().top : 0;
      // The page's own pane: the sidebar stands to its left on a wide window.
      const pane = document.getElementById("content")?.getBoundingClientRect().left ?? 0;
      const next = place(
        rect,
        { width: element.offsetWidth, height: element.offsetHeight },
        {
          width: window.innerWidth,
          height: window.innerHeight - Math.max(0, covered),
          left: Math.max(0, pane),
        },
      );
      setPosition((now) => (now?.top === next.top && now.left === next.left ? now : next));
    };
    place_.current();
    // What the panel is about may be drawn after this render (the mark of a highlight just made
    // is drawn in the page's effect): look again on the next frame.
    const frame =
      typeof requestAnimationFrame === "undefined"
        ? null
        : requestAnimationFrame(() => place_.current());
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
    };
  });

  useLayoutEffect(() => {
    const update = () => place_.current();
    // The panel's size changes with its content (a note being written): place it again.
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => update());
    if (panel.current) observer?.observe(panel.current);
    window.addEventListener("scroll", update, { passive: true, capture: true });
    window.addEventListener("resize", update);
    return () => {
      observer?.disconnect();
      window.removeEventListener("scroll", update, { capture: true });
      window.removeEventListener("resize", update);
    };
  }, []);

  useEffect(() => {
    if (!takeFocus) return;
    const element = panel.current;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // A note field that opened with the panel already has the focus: leave it there.
    if (element && !element.contains(document.activeElement))
      element.querySelector<HTMLElement>("button, a[href], textarea")?.focus();
    return () => {
      // Back to where it was, unless the owner has moved on to something else.
      const now = document.activeElement;
      if (before?.isConnected && (!now || now === document.body || element?.contains(now)))
        before.focus();
    };
  }, [takeFocus]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isEscape(event)) dismiss.current?.();
    };
    const onPress = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node)) dismiss.current?.();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPress);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPress);
    };
  }, []);

  const className = position ? "floating popover" : "floating popover unanchored";
  const style = position ? { top: position.top, left: position.left } : undefined;
  // Two literal roles, so the linter can see that each takes a label.
  return role === "dialog" ? (
    <div ref={panel} role="dialog" aria-label={label} className={className} style={style}>
      {children}
    </div>
  ) : (
    <div ref={panel} role="toolbar" aria-label={label} className={className} style={style}>
      {children}
    </div>
  );
}
