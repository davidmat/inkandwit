/**
 * A new member's first screen (milestone 19, criterion 20; decision 848): the empty Library
 * offers Add, the Chrome extension and the connector for an assistant, and Membership keeps the
 * last two for later.
 */
import type { Item } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { ADD } from "./events";
import { Library } from "./Library";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import { CONNECTOR_GUIDE, ConnectionsSection, EXTENSION_GUIDE, SHARE_GUIDE } from "./Setup";
import { emptyApi } from "./testing";
import { NO_HOVER } from "./use-media";

const STORE = "https://chromewebstore.google.com/detail/abcdefghijklmnopabcdefghijklmnop";
const CONNECTOR = "https://mcp.inkandwit.app/mcp";
const me = { id: "u", name: "Ada", admin: false };

const api = (over: Partial<Api> = {}): Api => ({
  ...emptyApi(),
  listItems: vi.fn(async () => ({ items: [], next: null })),
  setup: vi.fn(async () => ({ extensionStore: STORE, connector: CONNECTOR })),
  ...over,
});

/** The browser's clipboard, which jsdom has none of. */
function clipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
}

afterEach(() => {
  cleanup();
  clearNotices();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.unstubAllGlobals();
});

/** A phone or a tablet: a device with nothing that hovers. */
function onTouch() {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === NO_HOVER }));
}

describe("the Library of a member who has saved nothing", () => {
  it("welcomes them with Add, the extension's store page and the connector's address", async () => {
    render(<Library api={api()} me={me} view="reading" />);
    const welcome = (await screen.findByRole("heading", { name: "Welcome to your library" }))
      .parentElement as HTMLElement;
    expect(
      within(welcome)
        .getAllByRole("heading", { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(["Add a link or a file", "Save from Chrome", "Connect an assistant"]);
    // Add asks the shell for its Add dialog, as the empty shelf's own button does (#382).
    const asked = vi.fn();
    window.addEventListener(ADD, asked);
    fireEvent.click(within(welcome).getByRole("button", { name: "Add" }));
    window.removeEventListener(ADD, asked);
    expect(asked).toHaveBeenCalledTimes(1);
    const store = await within(welcome).findByRole("link", { name: "Get the extension" });
    expect(store.getAttribute("href")).toBe(STORE);
    expect(store.getAttribute("target")).toBe("_blank");
    expect(store.getAttribute("rel")).toBe("noopener noreferrer");
    expect(within(welcome).getByText(CONNECTOR).tagName).toBe("CODE");
    expect(
      within(welcome)
        .getByRole("link", { name: "How to connect an assistant" })
        .getAttribute("href"),
    ).toBe(CONNECTOR_GUIDE);
    // It stands in for the line an empty shelf says.
    expect(screen.queryByText(/^Nothing to read\./)).toBeNull();
  });

  it("offers a phone what a phone can do: choosing a file, and sharing from another app (decision 911)", async () => {
    onTouch();
    const setup = vi.fn(async () => ({ extensionStore: STORE, connector: CONNECTOR }));
    render(<Library api={api({ setup })} me={me} view="reading" />);
    const welcome = (await screen.findByRole("heading", { name: "Welcome to your library" }))
      .parentElement as HTMLElement;
    expect(
      within(welcome)
        .getAllByRole("heading", { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(["Add a link or a file", "Share from another app", "Connect an assistant"]);
    // No file is dropped on a phone, and no Chrome extension installed on one.
    expect(welcome.textContent).not.toMatch(/drop|Chrome|extension/i);
    expect(within(welcome).getByText(/choose a PDF, an EPUB or a text file/)).toBeTruthy();
    const guide = within(welcome).getByRole("link", { name: "How to share to Ink & Wit" });
    expect(guide.getAttribute("href")).toBe(SHARE_GUIDE);
    expect(guide.getAttribute("target")).toBe("_blank");
    expect(guide.getAttribute("rel")).toBe("noopener noreferrer");
    // The connector is the same on every device.
    expect(await within(welcome).findByText(CONNECTOR)).toBeTruthy();
  });

  it("puts what is done with the connector's address in one row under it", async () => {
    clipboard(vi.fn(async () => {}));
    render(<Library api={api()} me={me} view="reading" />);
    const address = await screen.findByText(CONNECTOR);
    const copy = screen.getByRole("button", { name: "Copy" });
    const guide = screen.getByRole("link", { name: "How to connect an assistant" });
    // The address has a line of its own, and Copy stands with the guide, a button of its size.
    expect(address.parentElement?.contains(copy)).toBe(false);
    expect(copy.parentElement).toBe(guide.parentElement);
    expect(copy.parentElement?.classList.contains("way-buttons")).toBe(true);
    expect(copy.classList.contains("small")).toBe(false);
  });

  it("says only that the shelf is empty once the library holds something", async () => {
    const setup = vi.fn(async () => ({ extensionStore: STORE, connector: CONNECTOR }));
    render(
      <Library
        api={api({
          setup,
          shelves: vi.fn(async () => ({
            reading: 0,
            reference: 1,
            done: 2,
            stacks: 0,
            all: 3,
            deleted: 0,
          })),
        })}
        me={me}
        view="reading"
      />,
    );
    expect(await screen.findByText(/^Nothing to read\./)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Welcome to your library" })).toBeNull();
    expect(setup).not.toHaveBeenCalled();
  });

  it("is on Reading only: another empty view says what it is for", async () => {
    render(<Library api={api()} me={me} view="stacks" />);
    expect(await screen.findByText(/^Nothing in the Archive\./)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Welcome to your library" })).toBeNull();
  });

  it("offers the guide where the environment has no store page", async () => {
    render(
      <Library
        api={api({ setup: vi.fn(async () => ({ extensionStore: null, connector: CONNECTOR })) })}
        me={me}
        view="reading"
      />,
    );
    const guide = await screen.findByRole("link", { name: "How to install the extension" });
    expect(guide.getAttribute("href")).toBe(EXTENSION_GUIDE);
    expect(screen.queryByRole("link", { name: "Get the extension" })).toBeNull();
    expect(await screen.findByText(CONNECTOR)).toBeTruthy();
  });

  it("still welcomes with Add and both guides when the answer never comes", async () => {
    const setup = vi.fn(async () => {
      throw new Error("offline");
    });
    render(<Library api={api({ setup })} me={me} view="reading" />);
    expect(await screen.findByRole("button", { name: "Add" })).toBeTruthy();
    await waitFor(() => expect(setup).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: "How to install the extension" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "How to connect an assistant" })).toBeTruthy();
    // No address is made up, and nothing is said to have failed: the guides say the same.
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is gone once something is saved", async () => {
    const saved: Item[] = [];
    let all = 0;
    const view = render(
      <Library
        api={api({
          listItems: vi.fn(async () => ({ items: saved, next: null })),
          shelves: vi.fn(async () => ({
            reading: all,
            reference: 0,
            done: 0,
            stacks: 0,
            all,
            deleted: 0,
          })),
        })}
        me={me}
        view="reading"
      />,
    );
    await screen.findByRole("heading", { name: "Welcome to your library" });
    all = 1;
    saved.push({
      id: "1",
      url: "https://example.com/a",
      type: "article",
      status: "ready",
      shelf: "reading",
      title: "A first page",
    } as Item);
    await act(async () => {
      window.dispatchEvent(new Event("library:changed"));
    });
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Welcome to your library" })).toBeNull(),
    );
    expect(view.container.textContent).toContain("A first page");
  });

  it("does not come back for a member who moved everything to Deleted", async () => {
    // No view holds anything, and the pages are still kept and can be restored: this library is
    // emptied, not new, so it gets the shelf's own line and button.
    render(
      <Library
        api={api({
          shelves: vi.fn(async () => ({
            reading: 0,
            reference: 0,
            done: 0,
            stacks: 0,
            all: 0,
            deleted: 2,
          })),
        })}
        me={me}
        view="reading"
      />,
    );
    await screen.findByText(/Nothing to read\./);
    expect(screen.getByRole("button", { name: "Add a link or a file" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Welcome to your library" })).toBeNull();
  });

  it("names dropping and the extension on an empty shelf only where a device has them", async () => {
    const emptied = () =>
      api({
        shelves: vi.fn(async () => ({
          reading: 0,
          reference: 0,
          done: 0,
          stacks: 0,
          all: 0,
          deleted: 2,
        })),
      });
    const first = render(<Library api={emptied()} me={me} view="reading" />);
    expect((await screen.findByText(/^Nothing to read\./)).textContent).toMatch(
      /drop one on this page, or save from the browser extension\.$/,
    );
    first.unmount();
    onTouch();
    const reading = render(<Library api={emptied()} me={me} view="reading" />);
    expect((await screen.findByText(/^Nothing to read\./)).textContent).toBe(
      "Nothing to read. What you mean to read, watch or listen to lands here.",
    );
    // The button says what to do, on every device.
    expect(screen.getByRole("button", { name: "Add a link or a file" })).toBeTruthy();
    reading.unmount();
    render(<Library api={emptied()} me={me} view="all" />);
    expect((await screen.findByText(/^Nothing saved yet\./)).textContent).toBe(
      "Nothing saved yet.",
    );
    expect(screen.getByRole("button", { name: "Add a link or a file" })).toBeTruthy();
  });
});

describe("the connector's address", () => {
  it("is copied with one press, and says so in the app's one place for notices", async () => {
    const writeText = vi.fn(async () => {});
    clipboard(writeText);
    render(
      <>
        <ConnectionsSection api={api()} />
        <Notices />
      </>,
    );
    // Found first: inside `act` the answer about the address would wait for the press.
    const copy = await screen.findByRole("button", { name: "Copy" });
    await act(async () => {
      fireEvent.click(copy);
    });
    expect(writeText).toHaveBeenCalledWith(CONNECTOR);
    expect(screen.getByRole("status").textContent).toContain("Copied the connector's address.");
  });

  it("says to copy it by hand where the browser refuses", async () => {
    const writeText = vi.fn(async () => {
      throw new Error("denied");
    });
    clipboard(writeText);
    render(
      <>
        <ConnectionsSection api={api()} />
        <Notices />
      </>,
    );
    const copy = await screen.findByRole("button", { name: "Copy" });
    await act(async () => {
      fireEvent.click(copy);
    });
    expect(screen.getByRole("status").textContent).toContain("copy it by hand");
  });
});

describe("the connected assistants (decision 1493)", () => {
  const at = Date.UTC(2026, 11, 20, 12);
  const claude = { id: "one", name: "Claude", connectedAt: at, lastUsedAt: at + 86_400_000 };
  const other = { id: "two", name: "<b>Other</b>", connectedAt: at, lastUsedAt: null };

  it("are listed by name with their days, and disconnected one at a time", async () => {
    const disconnectAssistant = vi.fn(async () => ({ connections: [other] }));
    render(
      <ConnectionsSection
        api={api({
          assistantConnections: vi.fn(async () => ({ connections: [claude, other] })),
          disconnectAssistant,
        })}
      />,
    );
    const list = await screen.findByRole("list", { name: "Connected assistants" });
    expect(list.textContent).toContain("last used on");
    // A name is the assistant's own words: shown as text.
    expect(list.textContent).toContain("<b>Other</b>");
    expect(list.textContent).toContain("not used since");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Disconnect Claude, connected on/ }));
    });
    expect(disconnectAssistant).toHaveBeenCalledWith("one");
    expect(list.querySelectorAll("li")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toContain("Claude is disconnected");
  });

  it("reads the list again when a disconnect fails, and says why", async () => {
    const assistantConnections = vi
      .fn()
      .mockResolvedValueOnce({ connections: [claude] })
      .mockResolvedValue({ connections: [] });
    render(
      <ConnectionsSection
        api={api({
          assistantConnections,
          disconnectAssistant: vi.fn(async () => {
            throw new Error("That is not here any more.");
          }),
        })}
      />,
    );
    const button = await screen.findByRole("button", { name: /^Disconnect Claude/ });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(screen.getByRole("alert").textContent).toBe("That is not here any more.");
    expect(screen.getByText("No assistant is connected to your account.")).toBeTruthy();
  });
});

describe("the connected extensions (#240)", () => {
  it("are listed with the day each was connected, and disconnected one at a time", async () => {
    const DAY = 86_400_000;
    const at = Date.UTC(2026, 11, 20, 12);
    const newer = {
      id: "a1b2c3d4e5f60718",
      client: "extension" as const,
      connectedAt: at,
      expiresAt: at + 180 * DAY,
    };
    const older = {
      id: "0f1e2d3c4b5a6978",
      client: "extension" as const,
      connectedAt: at - 30 * DAY,
      expiresAt: at + 150 * DAY,
    };
    const disconnectExtension = vi.fn(async () => ({ connections: [older] }));
    render(
      <ConnectionsSection
        api={api({
          extensionConnections: vi.fn(async () => ({ connections: [newer, older] })),
          disconnectExtension,
        })}
      />,
    );
    const list = await screen.findByRole("list", { name: "Connected apps" });
    expect(list.querySelectorAll("li")).toHaveLength(2);
    const buttons = screen.getAllByRole("button", {
      name: /^Disconnect the extension connected on/,
    });
    await act(async () => {
      fireEvent.click(buttons[0] as HTMLElement);
    });
    expect(disconnectExtension).toHaveBeenCalledWith(newer.id);
    expect(list.querySelectorAll("li")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toContain("asks to be connected again");
  });

  it("reads the list again when a disconnect fails, and says why", async () => {
    const at = Date.UTC(2026, 11, 20, 12);
    const gone = {
      id: "a1b2c3d4e5f60718",
      client: "extension" as const,
      connectedAt: at,
      expiresAt: at + 1,
    };
    const extensionConnections = vi
      .fn()
      .mockResolvedValueOnce({ connections: [gone] })
      .mockResolvedValueOnce({ connections: [] });
    render(
      <ConnectionsSection
        api={api({
          extensionConnections,
          disconnectExtension: vi.fn(async () => {
            throw new Error("That extension is no longer connected.");
          }),
        })}
      />,
    );
    const button = await screen.findByRole("button", { name: /^Disconnect the extension/ });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(screen.getByRole("alert").textContent).toBe("That extension is no longer connected.");
    expect(extensionConnections).toHaveBeenCalledTimes(2);
    expect(
      screen.getByText("No extension or iPhone app is connected to your account."),
    ).toBeTruthy();
  });

  it("says why the list could not be read", async () => {
    render(
      <ConnectionsSection
        api={api({
          extensionConnections: vi.fn(async () => {
            throw new Error("The library is away for a moment.");
          }),
        })}
      />,
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The library is away for a moment.",
    );
  });

  it("says when none is connected", async () => {
    render(
      <ConnectionsSection
        api={api({ extensionConnections: vi.fn(async () => ({ connections: [] })) })}
      />,
    );
    expect(
      await screen.findByText("No extension or iPhone app is connected to your account."),
    ).toBeTruthy();
  });
});
