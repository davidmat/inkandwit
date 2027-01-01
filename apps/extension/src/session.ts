/**
 * The extension's own session (decision 507). The extension has no host permission, so the browser
 * sends it no cookie for the API: it keeps a token in extension storage, which no page can read,
 * and sends it with every call. The owner gets it by connecting once (src/connect.ts).
 */
import { forgetPages } from "./page-index";

/** The session's key in `chrome.storage.local`; the service worker listens for its changes. */
export const SESSION_KEY = "session";

export async function sessionToken(): Promise<string | null> {
  const stored = (await chrome.storage.local.get(SESSION_KEY))[SESSION_KEY] as
    | { token?: unknown }
    | undefined;
  return typeof stored?.token === "string" ? stored.token : null;
}

export async function keepSession(session: { token: string; expiresAt: number }): Promise<void> {
  await chrome.storage.local.set({ [SESSION_KEY]: session });
}

/** Forgets the session, and the pages known saved by its account (page-index.ts, #268). */
export async function forgetSession(): Promise<void> {
  await Promise.all([chrome.storage.local.remove(SESSION_KEY), forgetPages()]);
}
