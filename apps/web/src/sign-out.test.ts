import { describe, expect, it, vi } from "vitest";
import { signOutHere } from "./sign-out";

const steps = (signOut: () => Promise<unknown>, stillSignedIn = true) => ({
  removeDevice: vi.fn(async () => {}),
  restoreDevice: vi.fn(async () => {}),
  signOut: vi.fn(signOut),
  stillSignedIn: vi.fn(async () => stillSignedIn),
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
    // The device's push row was taken off before the API was asked, and is added again.
    expect(failed.removeDevice).toHaveBeenCalled();
    expect(failed.restoreDevice).toHaveBeenCalled();
    expect(failed.discardWaiting).not.toHaveBeenCalled();
    expect(failed.forget).not.toHaveBeenCalled();
  });

  it("logs a device that cannot be added again, and still reports the failed sign-out", async () => {
    const failed = steps(async () => Promise.reject(new Error("offline")));
    failed.restoreDevice.mockRejectedValueOnce(new Error("503"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await signOutHere(failed, false)).toBe(false);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("push devices"), expect.any(Error));
      expect(failed.leaveDevice).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("ends the device's pushes, discards only if asked, and forgets, once signed out", async () => {
    const done = steps(async () => {});
    expect(await signOutHere(done, false)).toBe(true);
    // The device leaves the account while the session can still do it (#249).
    expect(done.removeDevice.mock.invocationCallOrder[0]).toBeLessThan(
      done.signOut.mock.invocationCallOrder[0] as number,
    );
    expect(done.leaveDevice).toHaveBeenCalled();
    expect(done.discardWaiting).not.toHaveBeenCalled();
    expect(done.forget).toHaveBeenCalled();
    const discarding = steps(async () => {});
    await signOutHere(discarding, true);
    expect(discarding.discardWaiting).toHaveBeenCalled();
  });

  it("takes a 401 as already signed out, and cleans up (#249)", async () => {
    const gone = steps(async () =>
      Promise.reject(Object.assign(new Error("401"), { status: 401 })),
    );
    expect(await signOutHere(gone, false)).toBe(true);
    expect(gone.leaveDevice).toHaveBeenCalled();
    expect(gone.forget).toHaveBeenCalled();
  });

  it("asks again after a sign-out with no answer, and cleans up when the session is gone", async () => {
    const lost = steps(async () => Promise.reject(new TypeError("Failed to fetch")), false);
    expect(await signOutHere(lost, false)).toBe(true);
    expect(lost.stillSignedIn).toHaveBeenCalled();
    expect(lost.restoreDevice).not.toHaveBeenCalled();
    expect(lost.forget).toHaveBeenCalled();
    // An answer that says no (a 5xx) needs no second question.
    const refused = steps(async () =>
      Promise.reject(Object.assign(new Error("503"), { status: 503 })),
    );
    expect(await signOutHere(refused, false)).toBe(false);
    expect(refused.stillSignedIn).not.toHaveBeenCalled();
  });
});
