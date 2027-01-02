import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { config } from "./config";
import { FIRST_PAGE } from "./first-reads";
import { PAGE_SIZE } from "./library-list";
import { SAID_AFTER_MS, useSaidWaiting, WaitingHere } from "./OutboxNotice";
import { asksToKeep, picturesOf } from "./offline";
import { PICTURES_AHEAD } from "./offline-rules";
import { ThisDeviceSection } from "./ThisDevice";

const held = vi.hoisted(() => ({ count: 0 }));
vi.mock("./outbox", async (original) => ({
  ...(await original<typeof import("./outbox")>()),
  waiting: async () => Array.from({ length: held.count }, () => ({})),
  waitingHere: async () => held.count,
}));

beforeEach(() => {
  held.count = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const withOutbox = { outbox: {} } as unknown as Api;

function Count({ online }: { online: boolean }) {
  return <output>{useSaidWaiting(withOutbox, "u1", online)}</output>;
}

describe("what is read ahead", () => {
  it("asks for the very page the Library opens on (#955)", () => {
    expect(FIRST_PAGE).toBe(PAGE_SIZE);
  });

  it("finds a text's pictures wherever they stand, each once, and no more than its share (#956)", () => {
    const image = (src: string) => ({ type: "image", src });
    const content = {
      blocks: [
        image("https://a.test/1.png"),
        { type: "quote", blocks: [image("https://a.test/2.png"), image("https://a.test/1.png")] },
        image("data:image/png;base64,AAAA"),
        // One kept with the item is the API's own, and is kept as a file.
        image(`${config.apiUrl}/items/a1/assets/3.png`),
        { type: "link", src: "https://a.test/page" },
      ],
    };
    expect(picturesOf(content)).toEqual(["https://a.test/1.png", "https://a.test/2.png"]);
    const gallery = Array.from({ length: 90 }, (_, n) => image(`https://a.test/${n}.png`));
    expect(picturesOf({ blocks: gallery })).toHaveLength(PICTURES_AHEAD);
  });
});

describe("keeping the copies for good (#957)", () => {
  it("knows the browser that asks its user", () => {
    expect(asksToKeep("Mozilla/5.0 (Macintosh; rv:140.0) Gecko/20100101 Firefox/140.0")).toBe(true);
    expect(asksToKeep("Mozilla/5.0 (Macintosh) AppleWebKit/605 Version/20.0 Safari/605")).toBe(
      false,
    );
  });

  it("asks after a press, says when the browser does not agree, and is gone once it does", async () => {
    let agrees = false;
    const persist = vi.fn(async () => agrees);
    vi.stubGlobal("navigator", {
      userAgent: "Firefox/140.0",
      storage: { persist, persisted: async () => agrees, estimate: async () => ({ usage: 2048 }) },
    });
    const api = { pushDevices: async () => ({ devices: [] }) } as unknown as Api;
    render(<ThisDeviceSection api={api} pushOn={false} />);
    const keep = await screen.findByRole("button", { name: "Keep offline copies on this device" });
    expect(persist).not.toHaveBeenCalled();
    fireEvent.click(keep);
    expect(await screen.findByText(/The browser did not agree/)).toBeTruthy();
    agrees = true;
    fireEvent.click(keep);
    expect(await screen.findByText(/They stay until you remove them/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Keep offline copies/ })).toBeNull();
    expect(screen.queryByText(/did not agree/)).toBeNull();
  });
});

describe("how many changes wait (#958)", () => {
  const said = () => screen.getByRole("status").textContent;

  it("says it at once without a network, and with one only once they have waited a while", async () => {
    vi.useFakeTimers();
    held.count = 2;
    const { rerender } = render(<Count online />);
    await act(async () => {});
    await act(() => vi.advanceTimersByTimeAsync(SAID_AFTER_MS - 100));
    expect(said()).toBe("0");
    rerender(<Count online={false} />);
    expect(said()).toBe("2");
    rerender(<Count online />);
    await act(async () => {});
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(said()).toBe("2");
  });

  it("says on the sign-in card that changes wait, and nothing when none do", async () => {
    const { unmount } = render(<WaitingHere api={withOutbox} />);
    await act(async () => {});
    expect(screen.queryByRole("status")).toBeNull();
    unmount();
    held.count = 1;
    render(<WaitingHere api={withOutbox} />);
    expect((await screen.findByRole("status")).textContent).toBe(
      "1 change waits to be sent from this device. It is sent once the member who made it signs in.",
    );
  });
});
