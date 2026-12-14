/**
 * Signing out of the app on this device (decisions 483, 484 and 705). The device is taken off the
 * account's push devices while the session still allows it; then the API signs out, and until it
 * confirms nothing else on the device changes, so a failed sign-out (offline, a 5xx) leaves the
 * owner signed in with their waiting changes, kept copies and push subscription as they were, and
 * the device is put back on the account.
 */
import type { Api } from "./api";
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
  /** Puts the device back when the sign-out then fails, so pushes keep coming. */
  restoreDevice: () => Promise<void>;
  signOut: () => Promise<unknown>;
  /** Ends this browser's push subscription and clears the badge, once signed out. */
  leaveDevice: () => Promise<void>;
  discardWaiting: () => Promise<void>;
  forget: () => Promise<void>;
}

/** Returns false, having changed nothing on the device, when the API did not sign out. */
export async function signOutHere(steps: SignOutSteps, discardWaiting: boolean): Promise<boolean> {
  await steps.removeDevice().catch(() => {});
  try {
    await steps.signOut();
  } catch (error) {
    // A 401: the session had already ended elsewhere, so this is signed out too.
    if ((error as { status?: unknown }).status !== 401) {
      await steps.restoreDevice().catch(() => {});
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
    leaveDevice: async () => endThisSubscription(await subscription),
    discardWaiting: () => discard(userId),
    forget: async () => {
      await forgetIds();
      // The service worker removes them too; this covers a browser without one.
      await removeOfflineCopies();
    },
  };
}
