/**
 * What lies over the page and holds the member there: a dialog, a phone's More sheet, an item's
 * details as a sheet (#865). While one is open, what is behind it is `inert`: no key, no press
 * and no swipe of a screen reader reaches it, where a Tab trap holds the Tab key alone.
 */
import { type RefObject, useLayoutEffect } from "react";

type Layer = { element: HTMLElement; root: HTMLElement | null };

/** The open layers, the latest last: only what is behind the latest one is out of reach. */
const layers: Layer[] = [];
let behind: Element[] = [];

/**
 * What is never put out of reach: the regions that say things aloud would fall silent, a notice
 * can come from the layer itself, and a press on the scrim is how a phone's sheet is closed.
 */
const ALWAYS = "[data-said], .notices, .scrim, script, style, link";

/** What is drawn around those while a layer is open is put out of reach too. */
const added = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => update());

/** Puts an element out of reach, or what is around the part of it that never is. */
function putAway(element: Element) {
  if (element.hasAttribute("inert") || element.matches(ALWAYS)) return;
  if (element.querySelector("[data-said], .notices")) {
    added?.observe(element, { childList: true });
    for (const child of element.children) putAway(child);
    return;
  }
  element.setAttribute("inert", "");
  behind.push(element);
}

function update() {
  added?.disconnect();
  for (const element of behind) element.removeAttribute("inert");
  behind = [];
  const top = layers[layers.length - 1];
  if (!top) return;
  const root = top.root ?? document.body;
  for (let at = top.element; at !== root && at.parentElement; at = at.parentElement) {
    added?.observe(at.parentElement, { childList: true });
    for (const other of at.parentElement.children) {
      if (other !== at) putAway(other);
    }
  }
}

/**
 * Puts what is around `layer` out of reach while `open`. `within` names the part of the page the
 * layer covers, when it does not cover all of it. Call it before any effect that moves the focus:
 * what it gives back must be in reach again when the focus returns there.
 */
export function useModalLayer(
  layer: RefObject<HTMLElement | null>,
  open = true,
  within?: string,
): void {
  useLayoutEffect(() => {
    const element = layer.current;
    if (!open || !element) return;
    const entry = { element, root: within ? element.closest<HTMLElement>(within) : null };
    layers.push(entry);
    update();
    return () => {
      layers.splice(layers.indexOf(entry), 1);
      update();
    };
  }, [layer, open, within]);
}

/** Whether a layer is the latest one open: of two dialogs, only that one answers Escape and Tab. */
export function isTopLayer(layer: RefObject<HTMLElement | null>): boolean {
  return layer.current !== null && layers[layers.length - 1]?.element === layer.current;
}

/** Gives the focus back to what opened a layer, or to the page when that is no longer there. */
export function giveBack(opener: Element | null) {
  if (opener?.isConnected && opener !== document.body) (opener as HTMLElement).focus?.();
  else if (opener && !opener.isConnected)
    document.getElementById("content")?.focus({ preventScroll: true });
}
