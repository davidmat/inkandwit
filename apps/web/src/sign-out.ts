/**
 * Signing out of the app on this device (decisions 483, 484 and 705). The API is asked first:
 * until it confirms, nothing on the device changes, so a failed sign-out (offline, a 5xx) leaves
 * the owner signed in with their waiting changes and this device's pushes as they were.
 */
import type { Api } from "./api";
import { removeOfflineCopies } from "./offline";
import { discard, forgetUser } from "./outbox";
import { currentSubscription, leaveThisDevice } from "./push";

export interface SignOutSteps {
  signOut: () => Promise<unknown>;
  /** Ends this browser's push subscription; the push service then reports it gone to the API. */
  leaveDevice: () => Promise<void>;
  discardWaiting: () => Promise<void>;
  forget: () => Promise<void>;
}

/** Returns false, having changed nothing on the device, when the API did not sign out. */
export async function signOutHere(steps: SignOutSteps, discardWaiting: boolean): Promise<boolean> {
  try {
    await steps.signOut();
  } catch {
    return false;
  }
  await steps.leaveDevice().catch(() => {});
  if (discardWaiting) await steps.discardWaiting().catch(() => {});
  await steps.forget().catch(() => {});
  return true;
}

/** The steps for the app's API and this browser. */
export function signOutSteps(api: Api, userId: string): SignOutSteps {
  return {
    signOut: () => api.signOut(),
    // Signed out by now, so the device's row is not removed here: ending the subscription makes
    // the push service answer 410, and the API removes the device at its next push.
    leaveDevice: async () => leaveThisDevice(api, await currentSubscription().catch(() => null)),
    discardWaiting: () => discard(userId),
    forget: async () => {
      await forgetUser(userId);
      // The service worker removes them too; this covers a browser without one.
      await removeOfflineCopies();
    },
  };
}
