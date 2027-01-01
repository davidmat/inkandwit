/**
 * What happens once a move to another screen is drawn (#861): the keyboard goes to the page, so
 * the next Tab is its first control and not the sidebar's next link, and the place is said.
 * Scrolling stays the router's. A change of query alone (a tab, a filter, a part of Membership)
 * is the same screen, and leaves both as they are.
 */
import { placeKept, sayPlace } from "./title";

/** What holds the keyboard for itself: a dialog or a panel that is open over the page. */
const HOLDS = "[role='dialog'], .popover";

export function arrived(change: {
  fromLocation?: { pathname: string } | undefined;
  toLocation: { pathname: string };
}) {
  const from = change.fromLocation?.pathname;
  // The first screen: the browser read its title, and the focus is where a page begins.
  if (from === undefined) return;
  if (from === change.toLocation.pathname) return placeKept();
  sayPlace();
  const content = document.getElementById("content");
  const active = document.activeElement;
  if (!content || active?.closest(HOLDS)) return;
  // The page kept the control that was pressed (an entry chosen in Feeds), or took the focus for
  // a place of its own. A notice is no part of the page: its link led here.
  if (active && active !== content && content.contains(active) && !active.closest(".notices"))
    return;
  content.focus({ preventScroll: true });
}
