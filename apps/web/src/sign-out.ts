/**
 * Signing out of the app on this device (decisions 483, 484 and 705). The device is taken off the
 * account's push devices while the session still allows it; then the API signs out, and until it
 * confirms nothing else on the device changes, so a failed sign-out (offline, a 5xx) leaves the
 * owner signed in with their waiting changes, kept copies and push subscription as they were, and
 * the device is added to the account again as a new device with the same subscription, name and
 * time zone.
 */
import type { Api } from "./api";
import { keepUnsentWords } from "./chat-words";
import { discardKeptDrafts } from "./draft-words";
import { removeOfflineCopies } from "./offline";
import { discard, forgetIds } from "./outbox";
import {
  currentSubscription,
  endThisSubscription,
  removeThisDevice,
  restoreThisDevice,
} from "./push";

export interface SignOutSteps {
  /**
   * Removes this device from the account's push devices. It runs first, while the session can
   * still do it; it is harmless offline, where the sign-out then fails anyway.
   */
  removeDevice: () => Promise<void>;
  /** Adds the device again (a new row, same subscription) when the sign-out then fails. */
  restoreDevice: () => Promise<void>;
  signOut: () => Promise<unknown>;
  /**
   * Whether the session still holds, asked after a sign-out that failed without an answer (the
   * request may have been applied and its answer lost).
   */
  stillSignedIn: () => Promise<boolean>;
  /** Ends this browser's push subscription and clears the badge, once signed out. */
  leaveDevice: () => Promise<void>;
  discardWaiting: () => Promise<void>;
  forget: () => Promise<void>;
}

/**
 * Returns false, having changed nothing on the device, when the API did not sign out.
 * `endedIsDone` is whether a session that is over means it is done: so for a sign-out, and not
 * for deleting the account, which only the API's own answer says has happened (#943).
 */
export async function signOutHere(
  steps: SignOutSteps,
  discardWaiting: boolean,
  endedIsDone = true,
): Promise<boolean> {
  await steps.removeDevice().catch(() => {});
  try {
    await steps.signOut();
  } catch (error) {
    // A 401: the session had already ended elsewhere, so this is signed out too. With no answer
    // at all, the API may have signed out before the answer was lost: asked again.
    const status = (error as { status?: unknown }).status;
    const signedOut =
      endedIsDone && (status === 401 || (status === undefined && !(await steps.stillSignedIn())));
    if (!signedOut) {
      await steps.restoreDevice().catch((failure: unknown) => {
        // Pushes stop until the owner turns them on again in Settings; nothing else is lost.
        console.warn("Could not add this device back to the account's push devices", failure);
      });
      return false;
    }
  }
  await steps.leaveDevice().catch(() => {});
  if (discardWaiting) await steps.discardWaiting().catch(() => {});
  await steps.forget().catch(() => {});
  return true;
}

/** The steps for the app's API and this browser. */
export function signOutSteps(api: Api, userId: string): SignOutSteps {
  const subscription = currentSubscription().catch(() => null);
  let removed: Awaited<ReturnType<typeof removeThisDevice>> = null;
  return {
    removeDevice: async () => {
      removed = await removeThisDevice(api, await subscription);
    },
    restoreDevice: async () => restoreThisDevice(api, await subscription, removed),
    signOut: () => api.signOut(),
    stillSignedIn: () =>
      api.me().then(
        (me) => me !== null,
        (error: { status?: unknown }) => error?.status !== 401,
      ),
    leaveDevice: async () => endThisSubscription(await subscription),
    discardWaiting: async () => {
      discardKeptDrafts(userId);
      await discard(userId);
    },
    forget: async () => {
      keepUnsentWords(userId, "");
      await forgetIds();
      // The service worker removes them too; this covers a browser without one.
      await removeOfflineCopies();
    },
  };
}
