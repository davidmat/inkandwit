import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { askToAdd, COLLECTIONS_CHANGED, cardsChanged, libraryChanged } from "./events";
import { clearNotices, notify } from "./notify";
import { isCurrent, Shell } from "./Shell";
import { emptyApi } from "./testing";

afterEach(() => {
  cleanup();
  clearNotices();
});

const collection = (id: string, name: string) => ({
  id,
  name,
  notForPublication: false,
  createdAt: 1,
  updatedAt: 1,
  itemCount: 0,
});

function api(admin = false) {
  return {
    ...emptyApi(),
    me: vi.fn(async () => ({ id: "u1", name: "David", admin })),
    listCollections: vi.fn(async () => ({
      collections: [collection("c1", "Sync engines"), collection("c2", "Essays on memory")],
    })),
    save: vi.fn(async () => ({}) as never),
  };
}

async function renderShell(path: string, a = api()) {
  await act(async () => {
    render(
      <Shell api={a} path={path} adminUrl="https://admin.example.test">
        <p>Page</p>
      </Shell>,
    );
  });
  return a;
}

describe("Shell", () => {
  it("moves focus into the phone's drawer, and closes it on Escape back to More (#276)", async () => {
    await renderShell("/");
    const more = screen.getByRole("button", { name: "More" });
    fireEvent.click(more);
    const nav = screen.getByRole("navigation", { name: "Sections" });
    expect(nav.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Close menu");
    // Shift+Tab from the first stop wraps to the drawer's last, and Tab from there to the first.
    const stops = [
      ...nav.querySelectorAll<HTMLElement>(
        "a[href], button:not(:disabled), input:not(:disabled), [tabindex='0']",
      ),
    ].filter((el) => !el.closest("[hidden]"));
    stops[0]?.focus();
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(stops[stops.length - 1]);
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(stops[0]);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(more);
  });

  it("puts the page behind the drawer out of reach, and back when it closes (#865)", async () => {
    await renderShell("/");
    // The page itself: the notices beside it in `#content` stay in reach.
    const page = document.querySelector("#content > :not(.notices-anchor)") as HTMLElement;
    const behind = () =>
      [page, document.querySelector(".topbar"), document.querySelector(".tabbar")].map((el) =>
        el?.hasAttribute("inert"),
      );
    expect(behind()).toEqual([false, false, false]);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(behind()).toEqual([true, true, true]);
    // The scrim is how a press closes it.
    const scrim = document.querySelector(".scrim") as HTMLElement;
    expect(scrim.hasAttribute("inert")).toBe(false);
    fireEvent.click(scrim);
    expect(behind()).toEqual([false, false, false]);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More" }));
  });

  it("closes the drawer and its Tab trap when the window grows past the phone's width (#276)", async () => {
    let matches = true;
    const listeners = new Set<() => void>();
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      get matches() {
        return query === "(max-width: 800px)" ? matches : false;
      },
      media: query,
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    })) as unknown as typeof window.matchMedia;
    try {
      await renderShell("/");
      const more = screen.getByRole("button", { name: "More" });
      fireEvent.click(more);
      expect(more.getAttribute("aria-expanded")).toBe("true");
      matches = false;
      act(() => {
        for (const listener of listeners) listener();
      });
      expect(more.getAttribute("aria-expanded")).toBe("false");
      // Tab is the browser's again: nothing is moved or held.
      const outside = document.createElement("button");
      document.body.append(outside);
      outside.focus();
      const tab = fireEvent.keyDown(window, { key: "Tab" });
      expect(tab).toBe(true);
      expect(document.activeElement).toBe(outside);
      outside.remove();
    } finally {
      window.matchMedia = matchMedia;
    }
  });

  it("gives focus back to More when a link in the drawer is followed (#276)", async () => {
    const a = api();
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(
        <Shell api={a} path="/">
          <p>Page</p>
        </Shell>,
      );
    });
    const more = screen.getByRole("button", { name: "More" });
    fireEvent.click(more);
    const nav = screen.getByRole("navigation", { name: "Sections" });
    within(nav).getByRole("link", { name: /^Chat/ }).focus();
    await act(async () => {
      view?.rerender(
        <Shell api={a} path="/chat">
          <p>Page</p>
        </Shell>,
      );
    });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(more);
  });

  it("closes the drawer when the Add dialog opens (#276)", async () => {
    await renderShell("/");
    const more = screen.getByRole("button", { name: "More" });
    fireEvent.click(more);
    fireEvent.click(screen.getByRole("button", { name: "Add links or files" }));
    await waitFor(() => expect(more.getAttribute("aria-expanded")).toBe("false"));
  });

  it("lists the four sections, the Librarian's places under it (decision 850)", async () => {
    await renderShell("/chat");
    const nav = screen.getByRole("navigation", { name: "Sections" });
    const names = within(nav)
      .getAllByRole("link")
      .map((a) => a.textContent?.trim().replace(/\s*\d+\s*\w+$/, ""));
    // After the wordmark and the search button come the four sections, then Collections and the
    // Writing desk.
    expect(names.slice(2)).toEqual([
      "Reading",
      "Reference",
      "Feeds",
      "Librarian",
      "Bulletin",
      "Chat",
      "Encyclopedia",
      "Collections",
      "Sync engines",
      "Essays on memory",
      "Writing desk",
    ]);
    const marked = (value: string) =>
      within(nav)
        .getAllByRole("link")
        .filter((a) => a.getAttribute("aria-current") === value)
        .map((a) => a.textContent?.trim());
    expect(marked("page")).toEqual(["Chat"]);
    // The Librarian's section is the one the page is in.
    expect(marked("true")).toEqual(["Librarian"]);
    const tabs = within(document.querySelector(".tabbar") as HTMLElement);
    expect(tabs.getAllByRole("link").map((a) => a.textContent?.trim())).toEqual([
      "Reading",
      "Reference",
      "Feeds",
      "Librarian",
    ]);
    expect(tabs.getByRole("link", { name: "Librarian" }).getAttribute("aria-current")).toBe("page");
  });

  it("starts with a skip link to the page's content", async () => {
    await renderShell("/");
    const links = screen.getAllByRole("link");
    expect(links[0]?.textContent).toBe("Skip to content");
    expect(links[0]?.getAttribute("href")).toBe("#content");
    expect(document.getElementById("content")?.tagName).toBe("MAIN");
  });

  it("counts Reading, unread entries and new cards beside their places", async () => {
    const a = {
      ...api(),
      shelves: vi.fn(async () => ({
        reading: 12,
        reference: 0,
        stacks: 0,
        done: 0,
        all: 12,
        deleted: 0,
      })),
      sources: vi.fn(async () => ({
        sources: [{ unreadCount: 3 }, { unreadCount: 4 }] as never,
      })),
      bulletin: vi.fn(async () => ({
        // The changes card is not on the board (acceptance round 1), so it is not counted.
        cards: [
          { state: "new" },
          { state: "seen" },
          { state: "new" },
          { state: "new", kind: "changes" },
        ] as never,
        next: null,
      })),
    };
    await renderShell("/", a);
    expect(await screen.findByRole("link", { name: /^Reading\s*12\s*reading$/ })).toBeTruthy();
    expect(await screen.findByRole("link", { name: /^Feeds\s*7\s*unread$/ })).toBeTruthy();
    expect(await screen.findByRole("link", { name: /^Bulletin\s*2\s*new$/ })).toBeTruthy();
    // The phone's tab bar has room for a dot, not a number; the number is still said (#378).
    const tabs = within(document.querySelector(".tabbar") as HTMLElement);
    for (const name of ["Feeds, 7 unread", "Librarian, 2 new on the Bulletin"]) {
      expect(tabs.getByRole("link", { name }).querySelector(".tab-dot"), name).toBeTruthy();
    }
    expect(tabs.getByRole("link", { name: "Reading" }).querySelector(".tab-dot")).toBeNull();
    expect(tabs.getByRole("link", { name: "Reference" }).querySelector(".tab-dot")).toBeNull();
    // A move elsewhere in the app (Archive, Done, Delete) updates the count at once.
    a.shelves.mockResolvedValue({
      reading: 11,
      reference: 0,
      stacks: 1,
      done: 0,
      all: 12,
      deleted: 0,
    });
    act(() => libraryChanged());
    expect(await screen.findByRole("link", { name: /^Reading\s*11\s*reading$/ })).toBeTruthy();
    // The board showed its cards, so none is new: only the count of cards is read again (#367).
    const [shelves, sources] = [a.shelves.mock.calls.length, a.sources.mock.calls.length];
    a.bulletin.mockResolvedValue({ cards: [{ state: "seen" }] as never, next: null });
    act(() => cardsChanged());
    await waitFor(() =>
      expect(screen.getByRole("link", { name: /^Bulletin/ }).textContent?.trim()).toBe("Bulletin"),
    );
    expect(tabs.getByRole("link", { name: "Librarian" }).querySelector(".tab-dot")).toBeNull();
    expect([a.shelves.mock.calls.length, a.sources.mock.calls.length]).toEqual([shelves, sources]);
  });

  it("shows the welcome screen without the shell when signed out", async () => {
    await renderShell("/activity", {
      ...emptyApi(),
      health: vi.fn(async () => ({
        status: "ok" as const,
        commit: "abc",
        environment: "local" as const,
      })),
    } as unknown as ReturnType<typeof api>);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByText("Page")).toBeNull();
    expect(screen.getByRole("button", { name: "Sign in with a passkey" })).toBeTruthy();
    expect(screen.queryByTestId("api-commit")).toBeNull(); // no commits on the page (decision 600)
    // The deploy check reads the API's commit from the root element instead.
    await waitFor(() => expect(document.documentElement.dataset.apiCommit).toBe("abc"));
  });

  it("opens Add with n, but not while typing", async () => {
    await renderShell("/");
    const input = document.createElement("input");
    document.body.append(input);
    fireEvent.keyDown(input, { key: "n" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(document.body, { key: "n" });
    expect(screen.getByRole("dialog", { name: "Add to your Library" })).toBeTruthy();
    input.remove();
  });

  it("opens Add when a page asks for it, as an empty shelf does (#382)", async () => {
    await renderShell("/");
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => askToAdd());
    expect(screen.getByRole("dialog", { name: "Add to your Library" })).toBeTruthy();
  });

  it("undoes with z what the newest notice offers, but not while typing (decision 827)", async () => {
    await renderShell("/");
    const first = vi.fn(async () => {});
    const second = vi.fn(async () => {});
    act(() => {
      notify({ text: "Marked “One” as read.", action: { label: "Undo", run: first } });
      notify({ text: "Archived “Two”.", action: { label: "Undo", run: second } });
    });
    // The notices are in the page's content, where the shell draws them.
    const content = document.getElementById("content") as HTMLElement;
    expect(within(content).getAllByRole("button", { name: "Undo" })).toHaveLength(2);
    const input = document.createElement("input");
    document.body.append(input);
    fireEvent.keyDown(input, { key: "z" });
    expect(second).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(document.body, { key: "z" });
    });
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(within(content).getAllByRole("button", { name: "Undo" })).toHaveLength(1);
    // A key held down repeats: that undoes nothing more, and the key is still the notice's.
    await act(async () => {
      expect(fireEvent.keyDown(document.body, { key: "z", repeat: true })).toBe(false);
    });
    expect(first).not.toHaveBeenCalled();
    // Once more, and the one before it is undone; with none left, z is the page's own key.
    await act(async () => {
      fireEvent.keyDown(document.body, { key: "z" });
    });
    expect(first).toHaveBeenCalledTimes(1);
    expect(fireEvent.keyDown(document.body, { key: "z" })).toBe(true);
    input.remove();
  });

  it("opens Search with / through the router, not a reload", async () => {
    const navigate = vi.fn();
    await act(async () => {
      render(
        <Shell api={api()} path="/" navigate={navigate}>
          <p>Page</p>
        </Shell>,
      );
    });
    fireEvent.keyDown(document.body, { key: "/" });
    expect(navigate).toHaveBeenCalledWith("/search");
  });

  it("leaves / to an editable element and keeps the Collections when they cannot be read (#275)", async () => {
    const navigate = vi.fn();
    const a = api();
    const page = (path: string) => (
      <Shell api={a} path={path} navigate={navigate}>
        <div contentEditable="plaintext-only" suppressContentEditableWarning data-testid="editable">
          Text
        </div>
      </Shell>
    );
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(page("/"));
    });
    fireEvent.keyDown(screen.getByTestId("editable"), { key: "/" });
    fireEvent.keyDown(document.body, { key: "/", isComposing: true });
    expect(navigate).not.toHaveBeenCalled();
    expect(await screen.findByText("Sync engines")).toBeTruthy();
    // Another page is no reason to read them again (#860); a Collection that was used is.
    await act(async () => {
      view?.rerender(page("/encyclopedia"));
    });
    expect(a.listCollections).toHaveBeenCalledTimes(1);
    a.listCollections.mockRejectedValueOnce(new Error("Offline"));
    await act(async () => {
      window.dispatchEvent(new Event(COLLECTIONS_CHANGED));
    });
    expect(a.listCollections).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Sync engines")).toBeTruthy();
  });

  it("shows Try again, not the sign-in screen, when the account check fails", async () => {
    const me = vi.fn().mockRejectedValueOnce(new Error("Network down"));
    me.mockResolvedValue({ id: "u1", name: "David", admin: false });
    await renderShell("/", { ...api(), me } as unknown as ReturnType<typeof api>);
    expect(screen.queryByRole("button", { name: "Sign in with a passkey" })).toBeNull();
    // The sentence as it came, once: no lead in front of it that says the same (decision 906).
    expect(screen.getByRole("alert").textContent).toBe("Network down");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(screen.getByRole("navigation", { name: "Sections" })).toBeTruthy();
  });

  it("puts the focus on the account menu's first item, and moves with the arrows (#862)", async () => {
    await renderShell("/");
    const button = screen.getByRole("button", { name: /David/ });
    fireEvent.click(button);
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Membership" }));
    fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Activity" }));
    fireEvent.keyDown(document, { key: "ArrowUp" });
    fireEvent.keyDown(document, { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Sign out" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.activeElement).toBe(button);
  });

  it("leaves /share with a replace, so Back does not open its dialog again (#867)", async () => {
    window.history.replaceState(null, "", "/share?url=https://example.com/a");
    const navigate = vi.fn();
    try {
      await act(async () => {
        render(
          <Shell api={api()} path="/share" search="?url=https://example.com/a" navigate={navigate}>
            <p>Page</p>
          </Shell>,
        );
      });
      const dialog = screen.getByRole("dialog", { name: "Add to your Library" });
      fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
      expect(navigate).toHaveBeenCalledWith("/", { replace: true });
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("closes the account menu on Escape and gives focus back", async () => {
    await renderShell("/");
    const button = screen.getByRole("button", { name: /David/ });
    fireEvent.click(button);
    expect(screen.getByRole("link", { name: "Membership" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("link", { name: "Membership" })).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("keeps settings in the account menu, with the way to the admin portal only for admins", async () => {
    await renderShell("/", api(false));
    expect(screen.queryByRole("link", { name: "Membership" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /David/ }));
    expect(screen.getByRole("link", { name: "Membership" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Admin/ })).toBeNull();
    cleanup();
    await renderShell("/", api(true));
    fireEvent.click(screen.getByRole("button", { name: /David/ }));
    // The app has no admin page (decision 871): the link leaves it for the portal's own site.
    const portal = screen.getByRole("link", { name: "Admin portal" });
    expect(portal.getAttribute("href")).toBe("https://admin.example.test");
  });

  it("opens the Add dialog, which saves several links at once", async () => {
    const a = await renderShell("/");
    expect(screen.queryByRole("textbox", { name: /Links/ })).toBeNull(); // no sidebar save field
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    const dialog = screen.getByRole("dialog", { name: "Add to your Library" });
    fireEvent.change(within(dialog).getByLabelText(/Links/), {
      target: {
        value: "https://example.com/a\nsee https://example.com/b, and https://example.com/a",
      },
    });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Save 2" }));
    });
    expect(a.save.mock.calls).toEqual([["https://example.com/a"], ["https://example.com/b"]]);
    expect(within(dialog).getByRole("status").textContent).toBe("Saved 2 items.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("uploads PDF and EPUB files from the Add dialog and skips other files", async () => {
    const a = api();
    const upload = vi.fn(async () => ({
      id: "new",
      type: "pdf" as const,
      status: "queued" as const,
    }));
    await renderShell("/", { ...a, upload });
    fireEvent.click(screen.getByRole("button", { name: "Add links or files" }));
    const input = screen.getByLabelText("Choose PDF, EPUB or text files") as HTMLInputElement;
    expect(input.accept).toBe(".pdf,.epub,.md,.markdown,.txt,application/pdf,application/epub+zip");
    const pdf = new File([new Uint8Array([37, 80, 68, 70])], "paper.pdf", {
      type: "application/pdf",
    });
    const png = new File([new Uint8Array([1])], "photo.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [pdf, png] } });
    expect(screen.getByRole("list", { name: "Files to add" }).textContent).toBe("paper.pdf ×");
    // The one that cannot be sent is named at once (#885).
    screen.getByText("Only PDF, EPUB, Markdown and text files can be saved; skipped photo.png.");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(upload).toHaveBeenCalledWith(pdf);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(within(screen.getByRole("dialog")).getByRole("status").textContent).toBe(
      "Saved 1 item. Open it",
    );
  });

  it("treats the reader as part of the Library", () => {
    expect(isCurrent("/items/abc", "/", "/?shelf=stacks")).toBe(true);
    // An item opened from Reference is in Reference (decision 850).
    expect(isCurrent("/items/abc", "/", "/reference")).toBe(false);
    expect(isCurrent("/items/abc", "/reference", "/reference")).toBe(true);
    expect(isCurrent("/items/abc", "/reference", "/")).toBe(false);
    expect(isCurrent("/bulletin", "/")).toBe(false);
    expect(isCurrent("/collections/c1", "/collections")).toBe(true);
  });
});
