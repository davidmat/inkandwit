import { describe, expect, it, vi } from "vitest";
import { signOutHere } from "./sign-out";

const steps = (signOut: () => Promise<unknown>) => ({
  signOut: vi.fn(signOut),
  leaveDevice: vi.fn(async () => {}),
  discardWaiting: vi.fn(async () => {}),
  forget: vi.fn(async () => {}),
});

describe("signing out here (decision 705)", () => {
  it("changes nothing on the device when the API does not sign out (#249)", async () => {
    const failed = steps(async () => Promise.reject(new Error("offline")));
    expect(await signOutHere(failed, true)).toBe(false);
    // Pushes, waiting changes and kept copies are all as they were.
    expect(failed.leaveDevice).not.toHaveBeenCalled();
    expect(failed.discardWaiting).not.toHaveBeenCalled();
    expect(failed.forget).not.toHaveBeenCalled();
  });

  it("ends the device's pushes, discards only if asked, and forgets, once signed out", async () => {
    const done = steps(async () => {});
    expect(await signOutHere(done, false)).toBe(true);
    expect(done.leaveDevice).toHaveBeenCalled();
    expect(done.discardWaiting).not.toHaveBeenCalled();
    expect(done.forget).toHaveBeenCalled();
    const discarding = steps(async () => {});
    await signOutHere(discarding, true);
    expect(discarding.discardWaiting).toHaveBeenCalled();
  });
});
