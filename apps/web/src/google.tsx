/**
 * Signing in with Google, on this app's side (milestone 19, criterion 9; decision 816). A round
 * trip leaves the page: the API answers the address at Google to go to, and sends the browser
 * back here with what came of it in `?google=`, one of a fixed list of words. The sentences for
 * those words are this app's own, so nothing an address says is shown as written.
 */
import { GOOGLE_OUTCOMES, type GoogleOutcome } from "@library/schema";

export interface GoogleReturn {
  outcome: GoogleOutcome;
  /** The day in `until`, in words, for an account that is closed or was deleted. */
  until: string | null;
}

const DAY = new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeZone: "UTC" });

/** A day written as `2027-01-08`, in words; null for anything else. */
export function dayInWords(day: string | null): string | null {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(at) ? null : DAY.format(at);
}

/** What a round trip to Google came to, from the address the API sent the browser back to. */
export function googleReturn(search: string): GoogleReturn | null {
  const params = new URLSearchParams(search);
  const outcome = params.get("google");
  if (!outcome || !(GOOGLE_OUTCOMES as readonly string[]).includes(outcome)) return null;
  return { outcome: outcome as GoogleOutcome, until: dayInWords(params.get("until")) };
}

/** Takes it out of the address once it was read, so that a reload does not say it again. */
export function forgetGoogleReturn() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("google")) return;
  url.searchParams.delete("google");
  url.searchParams.delete("until");
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

/**
 * Google's mark, as Google draws it: its four colours are the mark and not this app's inks, and
 * it sits on white in both themes (`.google-mark` in riso.css).
 */
export function GoogleMark() {
  return (
    <span className="google-mark">
      <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true" focusable="false">
        <path
          fill="#EA4335"
          d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
        />
        <path
          fill="#4285F4"
          d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
        />
        <path
          fill="#FBBC05"
          d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
        />
        <path
          fill="#34A853"
          d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
        />
      </svg>
    </span>
  );
}
