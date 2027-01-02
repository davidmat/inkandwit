/**
 * The browser tab's title (decision 785): what is open, then the place it is in, then the app's
 * name, such as "Agent scaffolding · Encyclopedia · Ink & Wit". The tab strip, the history and a
 * bookmark can then tell one page from another, and a screen reader says where a link led.
 *
 * The shell names the place from the address, so a page has its title while it still loads. A
 * page that shows one thing (an item, an Encyclopedia page, an entry, a Collection, a draft)
 * adds that thing's name with `usePageTitle` once it knows it; the name goes again when the page
 * does, so the next page never carries the last one's title.
 */
import { useEffect } from "react";
import { announcePlace } from "./announce";

/**
 * The app's name. `main.tsx` gives the environment's name at the start (`nameApp`), as the
 * manifest has it: "Ink & Wit staging" on staging (decision 520). This module reads no build
 * variable itself, so the pages that use it can be bundled without Vite, as the drop test does.
 */
let app = "Ink & Wit";

export function nameApp(name: string) {
  app = name;
  show();
}

/** The places by the start of their address; an item is read in the Library. */
const PLACES: [string, string][] = [
  ["/reference", "Reference"],
  ["/items", "Library"],
  ["/share", "Library"],
  ["/periodicals", "Feeds"],
  ["/encyclopedia", "Encyclopedia"],
  ["/collections", "Collections"],
  ["/chat", "Chat"],
  ["/bulletin", "Bulletin"],
  ["/desk", "Writing desk"],
  ["/search", "Search"],
  ["/membership", "Membership"],
  ["/activity", "Activity"],
  ["/deleted", "Deleted"],
  ["/confirm", "Confirm it is you"],
  ["/confirm-email", "Confirm your e-mail address"],
  ["/recover", "Lost your passkey?"],
  ["/sign-up", "Create an account"],
];

/** The name of the place an address is in, or null where the app's name says enough. */
export function placeFor(path: string): string | null {
  if (path === "/") return "Reading";
  const place = PLACES.find(([start]) => path === start || path.startsWith(`${start}/`));
  return place ? place[1] : null;
}

/** The title for a thing in a place; either may be missing. */
export function titleFor(name: string | null, place: string | null): string {
  return [name, place, app].filter(Boolean).join(" · ");
}

let place: string | null = null;
/** The names pages have given, the latest last: one at a time in practice. */
const names: { name: string }[] = [];

const named = () => names[names.length - 1]?.name ?? null;

function show() {
  document.title = titleFor(named(), place);
  if (arriving === "named") said();
}

/**
 * A move to another screen says where it led, once (#861): the title without the app's name. The
 * place is known at once and is said after a moment, so that a thing that is there by then is
 * said with it; one that is named later is said when it comes, unless the member has moved on.
 */
let arriving: "drawn" | "named" | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const SAY_MS = 250;
/** How long a page may take to name its thing; a name that changes later was typed. */
const NAME_MS = 8000;

function said() {
  const name = named();
  const where = [name, place].filter(Boolean).join(" · ");
  if (arriving === "named" && !name) return;
  if (where) announcePlace(where);
  clearTimeout(timer);
  arriving = name ? null : "named";
  if (!name) timer = setTimeout(placeKept, NAME_MS);
}

/** Another screen is drawn: its name is said. */
export function sayPlace() {
  clearTimeout(timer);
  arriving = "drawn";
  timer = setTimeout(said, SAY_MS);
}

/** The screen stays: what a tab or a filter of it is called is not said. */
export function placeKept() {
  if (arriving === "drawn") return;
  clearTimeout(timer);
  arriving = null;
}

/** The shell's part: the place, from the address. */
export function usePlaceTitle(name: string | null) {
  useEffect(() => {
    place = name;
    show();
  }, [name]);
}

/** A page's part: the name of the one thing it shows, once it is known. */
export function usePageTitle(name: string | null | undefined) {
  useEffect(() => {
    const text = name?.replace(/\s+/g, " ").trim();
    if (!text) return;
    const entry = { name: text };
    names.push(entry);
    show();
    return () => {
      names.splice(names.indexOf(entry), 1);
      show();
    };
  }, [name]);
}
