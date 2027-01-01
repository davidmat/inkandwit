/**
 * What a page says after a change (#740). The answer to a change is a redirect, and its address
 * names what was done by one of the names below: the words come from this list, so nothing a
 * person typed is ever in an address. `Layout` says them once, and the fragment opens the page at
 * the row or the card the change was made to, which the stylesheet marks (`:target`).
 */
import { REMOVAL_GRACE_DAYS } from "@library/schema";

const counted = (one: string, many: string) => (n: number) =>
  n === 1 ? `1 ${one}` : `${new Intl.NumberFormat("en-GB").format(n)} ${many}`;

export const DONE = {
  paused: "The account is paused.",
  resumed: "The account is open again.",
  removed: `The account is closed. It is deleted for good in ${REMOVAL_GRACE_DAYS} days, and can be reopened until then.`,
  restored: "The account is reopened, with all of it.",
  "invitations-set": "The member's invitations are set.",
  "google-on": "Signing in with Google is on.",
  "google-off": "Signing in with Google is off.",
  "allowance-set": "The allowance is set.",
  "fair-use-saved": "The settings of fair use are saved.",
  "letters-sent": counted("message was sent again.", "messages were sent again."),
  "letters-deleted": counted("message was deleted.", "messages were deleted."),
  "service-on": "The service is on.",
  "service-off": "The service is off.",
  answered: "Your answer is sent.",
  "message-sent": "The message is sent. Members see it when they next open the app.",
  "message-withdrawn": "The message is taken back. Nobody sees it any more.",
  "report-answered":
    "The page is no longer shared. Its member reads your answer where they reported it.",
  "limits-saved": "The limits are saved.",
  "invite-sent-again": "The invite is sent again, with a new link. The old link no longer works.",
  "invite-withdrawn": "The invite is withdrawn.",
  "requests-declined": counted(
    "request is declined and deleted. Nothing was sent.",
    "requests are declined and deleted. Nothing was sent.",
  ),
  "form-open": "The form on the homepage is open.",
  "form-closed": "The form on the homepage is closed.",
  "moves-asked": counted("library is asked to move.", "libraries are asked to move."),
  "removals-repeated": counted(
    "removed address was told to shared work again.",
    "removed addresses were told to shared work again.",
  ),
  "sign-up-saved": "The settings of sign-up are saved.",
  "oldest-set": "The oldest version served is saved.",
  "review-closed": "The way in for Apple's reviewer is closed.",
  "feed-saved": "The feed's recipe is saved.",
  "feed-read": "The feed's page was read.",
  "feed-paused": "The feed is paused.",
  "feed-resumed": "The feed is active again.",
  "feed-deleted": "The feed is deleted.",
  "model-set": "The model is chosen.",
  "model-reset": "The model is back at its default.",
  "reembed-started": "Re-embedding is started again.",
  "job-asked": "The job is asked for. Its row says how it went.",
  "job-busy": "The job was under way already, so it was not asked for again.",
  "reading-recorded": "The reading is written into the log.",
} satisfies Record<string, string | ((n: number) => string)>;

export type Done = keyof typeof DONE;

/** Where a page is opened after a change: its path, what was done, and the place it was done at. */
export function doneAt(path: string, done: Done, options: { at?: string; n?: number } = {}) {
  const query = `${path.includes("?") ? "&" : "?"}done=${done}`;
  const count = options.n === undefined ? "" : `&n=${options.n}`;
  return `${path}${query}${count}${options.at ? `#${encodeURIComponent(options.at)}` : ""}`;
}

/** What the address says was done, in the list's words; null for anything else. */
export function doneWords(done: string | undefined, n: string | undefined): string | null {
  if (!done || !Object.hasOwn(DONE, done)) return null;
  const words: string | ((n: number) => string) = DONE[done as Done];
  if (typeof words === "string") return words;
  return n && /^\d{1,9}$/.test(n) ? words(Number(n)) : null;
}
