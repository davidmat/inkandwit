/** Notifications on this device (decision 528): every sentence is true when it is said (#945). */
import type { PushDevice } from "@library/schema";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Api, ApiError } from "./api";
import { OFFLINE_MESSAGE } from "./offline-rules";
import { ThisDeviceSection } from "./ThisDevice";
import { emptyApi } from "./testing";

const phone: PushDevice = {
  id: "d1",
  endpoint: "https://push.example.test/1",
  name: "Safari on iPhone",
  timeZone: "Europe/Brussels",
  createdAt: 1,
  lastPushAt: null,
};

const permission = (now: string, answer = now) =>
  vi.stubGlobal("Notification", { permission: now, requestPermission: async () => answer });

const device = async (over: Partial<Api> = {}, pushOn: boolean | null = true) => {
  const api: Api = {
    ...emptyApi(),
    pushKey: vi.fn(async () => ({ publicKey: "AQID", apps: false })),
    pushDevices: vi.fn(async () => ({ devices: [phone] })),
    ...over,
  };
  await act(async () => {
    render(<ThisDeviceSection api={api} pushOn={pushOn} />);
  });
};

beforeEach(() => {
  vi.stubGlobal("PushManager", {});
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { getRegistration: async () => undefined },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
});

const box = () => screen.queryByLabelText("Notify me on this device");

describe("notifications on this device", () => {
  it("does not call a question that was closed blocked", async () => {
    permission("default");
    await device();
    await act(async () => {
      fireEvent.click(box() as HTMLElement);
    });
    expect(screen.getByText(/were not turned on\. Tick the box again/)).toBeTruthy();
    expect(screen.queryByText(/blocks notifications/)).toBeNull();
    expect(box()).toBeTruthy();
  });

  it("offers no box where the browser blocks them, and says where that is set", async () => {
    permission("denied");
    await device();
    expect(box()).toBeNull();
    expect(screen.getByText(/This browser blocks notifications from Ink & Wit/)).toBeTruthy();
    cleanup();
    // Blocked just now, in answer to the question.
    permission("default", "denied");
    await device();
    await act(async () => {
      fireEvent.click(box() as HTMLElement);
    });
    expect(box()).toBeNull();
  });

  it("keeps the row of a device that could not be removed, and says so", async () => {
    permission("default");
    await device({
      removePushDevice: vi.fn(async () => {
        throw new ApiError(503, OFFLINE_MESSAGE);
      }),
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Remove Safari on iPhone" }));
    });
    expect(screen.getByRole("alert").textContent).toBe(
      `Safari on iPhone could not be removed. ${OFFLINE_MESSAGE}`,
    );
    expect(screen.queryByText(/no longer gets notifications/)).toBeNull();
    expect(screen.getByRole("button", { name: "Remove Safari on iPhone" })).toBeTruthy();
  });

  it("needs a connection, which the rest of the section does not (#944)", async () => {
    permission("default");
    await device(
      {
        pushDevices: vi.fn(async () => {
          throw new ApiError(503, OFFLINE_MESSAGE);
        }),
      },
      null,
    );
    expect(screen.getByText("Needs a connection.")).toBeTruthy();
    expect(box()).toBeNull();
    expect(screen.queryByText(/Nothing is sent while/)).toBeNull();
    expect(screen.getByRole("button", { name: "Remove offline copies" })).toBeTruthy();
  });
});
