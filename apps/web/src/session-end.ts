/**
 * A session that ended while the app is open (decision 1640). The API answers 401 to whatever is
 * asked next, and the client (`api/core.ts`) then waits here instead of failing: the shell asks
 * the member to sign in again in a dialog over the page, which stays as it is, and once they have,
 * the call goes out again and the page never knew. Closed without signing in, the call fails with
 * `SIGNED_OUT`.
 *
 * This file is only the place where the two meet, so the client needs no shell and the shell no
 * client. Where no shell listens (a page drawn alone in a test), a call fails at once.
 */

/** What met the end of the session: a read, a change, or the member pressing Sign in. */
export type EndedBy = "read" | "change" | "member";

/** Answers true once the same member is signed in again, and false when they are not. */
type SignInAgain = (by: EndedBy) => Promise<boolean>;

let listener: SignInAgain | null = null;

/** The shell's: what to do when a call finds that the session ended. */
export function onSessionEnded(ask: SignInAgain): () => void {
  listener = ask;
  return () => {
    if (listener === ask) listener = null;
  };
}

/** Says that the session ended, and waits for the member to sign in again. */
export function sessionEnded(by: EndedBy): Promise<boolean> {
  return listener?.(by) ?? Promise.resolve(false);
}
