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
import { CONNECTOR_GUIDE, ConnectionsSection, EXTENSION_GUIDE } from "./Setup";
import { emptyApi } from "./testing";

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
});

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
    expect(await screen.findByText(/^Nothing in the Stacks\./)).toBeTruthy();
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
