// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddDialog } from "./AddDialog";
import type { Api } from "./api";
import { NO_HOVER } from "./use-media";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AddDialog", () => {
  it("asks a phone to choose its files, and a computer to drop or choose them (decision 911)", () => {
    const computer = render(<AddDialog api={{} as Api} onClose={() => undefined} />);
    const area = () => document.querySelector(".drop-area") as HTMLElement;
    expect(area().textContent).toBe("Drop PDF, EPUB or text files here, or choose files");
    computer.unmount();
    // A device with nothing that hovers has no window beside the app to drag a file from.
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === NO_HOVER }));
    render(<AddDialog api={{} as Api} onClose={() => undefined} />);
    expect(area().textContent).toBe("Choose PDF, EPUB or text files");
    // The same field takes the files, under the same name.
    expect(screen.getByLabelText("Choose PDF, EPUB or text files").getAttribute("type")).toBe(
      "file",
    );
  });

  it("keeps focus in the dialog when its parent re-renders, and gives it back on close", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const api = {} as Api;
    const { rerender, unmount } = render(<AddDialog api={api} onClose={() => undefined} />);
    const field = screen.getByRole("textbox");
    expect(document.activeElement).toBe(field);
    const onClose = vi.fn();
    rerender(<AddDialog api={api} onClose={onClose} />);
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("closes on a click on the dimmed page, but not with links in it that would be lost (#379)", () => {
    const onClose = vi.fn();
    render(<AddDialog api={{} as Api} onClose={onClose} />);
    const backdrop = screen.getByRole("dialog").parentElement as HTMLElement;
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "https://a.example/post" } });
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
    // Escape and Close are the ways out with links in it. With nothing typed, the click closes it.
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "  " } });
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("offers to subscribe to a feed, and files each link where its choice says (decision 851)", async () => {
    const FEED = "https://fieldnotes.example.org/feed/";
    const SITE = "https://inkandswitch.example/";
    const ESSAY = "https://inkandswitch.example/essay/local-first";
    const REPO = "https://github.com/a/b";
    const source = (address: string, title: string, self: boolean) => ({
      kind: "k1",
      label: "Feed",
      title,
      settings: { address },
      self,
    });
    let n = 0;
    const api = {
      checkLinks: vi.fn(async (urls: string[]) => ({
        links: urls.map((url) => ({
          url,
          source:
            url === FEED
              ? source(FEED, "Field Notes", true)
              : url.startsWith(SITE)
                ? source(`${SITE}feed.xml`, "Ink & Switch", false)
                : null,
        })),
      })),
      save: vi.fn(async (url: string) => ({
        id: `i${++n}`,
        type: url === REPO ? ("repo" as const) : ("article" as const),
        status: "queued" as const,
      })),
      subscribe: vi.fn(async (_kind: string, settings: Record<string, string>) => ({
        title: settings.address === FEED ? "Field Notes" : "Ink & Switch",
        address: settings.address,
      })),
      moveToShelf: vi.fn(async () => ({})),
    } as unknown as Api;
    render(<AddDialog api={api} onClose={() => undefined} />);
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: [FEED, SITE, ESSAY, REPO].join("\n") },
    });
    const plan = screen.getByRole("list", { name: "What Save does with each link" });
    const choice = (name: string) =>
      within(plan).getByRole("combobox", { name: `What to do with ${name}` }) as HTMLSelectElement;
    // A feed's address is subscribed to, and so is a site's front page that names one; an article
    // on that site is saved, and a repo goes to Reference.
    await waitFor(() => expect(choice("fieldnotes.example.org/feed/").value).toBe("subscribe"));
    expect(api.checkLinks).toHaveBeenCalledTimes(1);
    expect(choice("inkandswitch.example").value).toBe("subscribe");
    expect([...choice("inkandswitch.example").options].map((o) => o.textContent)).toEqual([
      "Subscribe to Ink & Switch (Feed)",
      "Save to Reading",
      "Save to Reference",
    ]);
    expect(choice("inkandswitch.example/essay/local-first").value).toBe("reading");
    expect(choice("github.com/a/b").value).toBe("reference");
    // The owner keeps the site's front page, and sends the essay to Reference.
    fireEvent.change(choice("inkandswitch.example"), { target: { value: "reading" } });
    fireEvent.change(choice("inkandswitch.example/essay/local-first"), {
      target: { value: "reference" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save 4" }));
    const status = await screen.findByRole("status");
    expect(api.subscribe).toHaveBeenCalledTimes(1);
    expect(api.subscribe).toHaveBeenCalledWith("k1", { address: FEED });
    expect((api.save as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0])).toEqual([
      SITE,
      ESSAY,
      REPO,
    ]);
    // The essay is moved by the owner's choice; the repo was filed there by the API.
    expect(api.moveToShelf).toHaveBeenCalledTimes(1);
    expect(api.moveToShelf).toHaveBeenCalledWith("i2", "reference");
    expect(status.textContent).toContain("Saved 3 items, 2 of them to Reference.");
    expect(status.textContent).toContain("Subscribed to “Field Notes”.");
    expect(screen.getByRole("link", { name: "Open Feeds" }).getAttribute("href")).toBe(
      "/periodicals",
    );
  });

  it("moves a repo the owner sends to Reading out of Reference", async () => {
    const api = {
      checkLinks: vi.fn(async (urls: string[]) => ({
        links: urls.map((url) => ({ url, source: null })),
      })),
      save: vi.fn(async () => ({ id: "r1", type: "repo" as const, status: "queued" as const })),
      moveToShelf: vi.fn(async () => ({})),
    } as unknown as Api;
    render(<AddDialog api={api} onClose={() => undefined} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "https://github.com/a/b" } });
    const plan = screen.getByRole("list", { name: "What Save does with each link" });
    const choice = within(plan).getByRole("combobox", {
      name: "What to do with github.com/a/b",
    }) as HTMLSelectElement;
    await waitFor(() => expect(api.checkLinks).toHaveBeenCalledTimes(1));
    expect(choice.value).toBe("reference");
    fireEvent.change(choice, { target: { value: "reading" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const status = await screen.findByRole("status");
    // The API filed it in Reference (decision 205); the owner's choice moves it back.
    expect(api.moveToShelf).toHaveBeenCalledWith("r1", "reading");
    expect(status.textContent).not.toContain("Reference");
  });

  it("reports a move that fails as a save that was not filed, not as a failed save", async () => {
    const api = {
      checkLinks: vi.fn(async (urls: string[]) => ({
        links: urls.map((url) => ({ url, source: null })),
      })),
      save: vi.fn(async () => ({ id: "a1", type: "article" as const, status: "queued" as const })),
      moveToShelf: vi.fn(async () => {
        throw new Error("offline");
      }),
    } as unknown as Api;
    render(<AddDialog api={api} onClose={() => undefined} />);
    const essay = "https://example.com/essay";
    fireEvent.change(screen.getByRole("textbox"), { target: { value: essay } });
    const plan = screen.getByRole("list", { name: "What Save does with each link" });
    await waitFor(() => expect(api.checkLinks).toHaveBeenCalledTimes(1));
    fireEvent.change(within(plan).getByRole("combobox"), { target: { value: "reference" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const status = await screen.findByRole("status");
    expect(status.textContent).toContain("Saved 1 item.");
    expect(status.textContent).toContain(`Not filed as you chose: ${essay} (offline).`);
    expect(status.textContent).not.toContain("could not be saved");
  });

  it("checks a link Save is pressed on before its check ran, and subscribes to a feed", async () => {
    const feed = "https://example.org/feed.xml";
    const api = {
      checkLinks: vi.fn(async (urls: string[]) => ({
        links: urls.map((url) => ({
          url,
          source: {
            kind: "k1",
            label: "Feed",
            title: "A feed",
            settings: { address: url },
            self: true,
          },
        })),
      })),
      save: vi.fn(),
      subscribe: vi.fn(async () => ({ title: "A feed", address: feed })),
    } as unknown as Api;
    render(<AddDialog api={api} onClose={() => undefined} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: feed } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("status");
    expect(api.subscribe).toHaveBeenCalledWith("k1", { address: feed });
    expect(api.save).not.toHaveBeenCalled();
  });

  it("checks every link on Save, more than one list at a time when it must", async () => {
    const feeds = Array.from({ length: 21 }, (_, i) => `https://example.org/${i}/feed.xml`);
    const api = {
      checkLinks: vi.fn(async (urls: string[]) => ({
        links: urls.map((url) => ({
          url,
          source: { kind: "k1", label: "Feed", title: url, settings: { address: url }, self: true },
        })),
      })),
      save: vi.fn(),
      subscribe: vi.fn(async (_kind: string, settings: Record<string, string>) => ({
        title: settings.address,
        address: settings.address,
      })),
    } as unknown as Api;
    render(<AddDialog api={api} onClose={() => undefined} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: feeds.join("\n") } });
    fireEvent.click(screen.getByRole("button", { name: "Save 21" }));
    await screen.findByRole("status");
    const asked = (api.checkLinks as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0].length);
    expect(asked).toEqual([20, 1]);
    expect(api.subscribe).toHaveBeenCalledTimes(21);
    expect(api.save).not.toHaveBeenCalled();
  });

  it("saves as before when the links cannot be checked", async () => {
    const api = {
      checkLinks: vi.fn(async () => {
        throw new Error("offline");
      }),
      save: vi.fn(async () => ({ id: "i1", type: "article" as const, status: "queued" as const })),
    } as unknown as Api;
    render(<AddDialog api={api} onClose={() => undefined} />);
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "https://example.com/feed" },
    });
    await waitFor(() => expect(api.checkLinks).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText("Checking…")).toBeNull());
    // The owner is told the link was not checked, and Save asks once more before saving a page.
    expect(screen.getByText("Not checked yet: Save tries again.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("status")).textContent).toContain("Saved 1 item.");
    expect(api.checkLinks).toHaveBeenCalledTimes(2);
  });

  it("says when a save went to Reference, with a link there", async () => {
    let n = 0;
    const api = {
      save: vi.fn(async () => ({
        id: `i${++n}`,
        type: n === 1 ? ("article" as const) : ("repo" as const),
        status: "queued" as const,
      })),
    } as unknown as Api;
    render(<AddDialog api={api} onClose={() => undefined} />);
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "https://a.example/post https://github.com/a/b" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save 2" }));
    const status = await screen.findByRole("status");
    expect(status.textContent).toContain("Saved 2 items, 1 of them to Reference.");
    expect(screen.getByRole("link", { name: "Open Reference" }).getAttribute("href")).toBe(
      "/reference",
    );
  });

  it("closes when Open Reference is followed, and keeps Tab on the link inside (#276)", async () => {
    const api = {
      save: vi.fn(async () => ({ id: "i1", type: "repo" as const, status: "queued" as const })),
    } as unknown as Api;
    const onClose = vi.fn();
    render(<AddDialog api={api} onClose={onClose} />);
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "https://github.com/a/b" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const link = await screen.findByRole("link", { name: "Open Reference" });
    // The link is one of the dialog's stops: Tab from outside the controls enters at the first,
    // and Shift+Tab from the first wraps to the last, the link.
    const dialog = screen.getByRole("dialog");
    const stops = [
      ...dialog.querySelectorAll<HTMLElement>(
        "textarea, input:not(:disabled), button:not(:disabled), a[href]",
      ),
    ];
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(stops[0]);
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(link);
    link.addEventListener("click", (e) => e.preventDefault());
    // Opened in a new tab or window, the shelf leaves this dialog as it was.
    fireEvent.click(link, { ctrlKey: true });
    fireEvent.click(link, { metaKey: true });
    fireEvent.click(link, { button: 1 });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(link);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("lists a file chosen twice once (#276)", () => {
    render(<AddDialog api={{} as Api} onClose={() => undefined} />);
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no file input");
    const file = new File(["%PDF-1.7"], "paper.pdf", { type: "application/pdf", lastModified: 1 });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.change(input, { target: { files: [file] } });
    expect(screen.getAllByRole("button", { name: "Remove paper.pdf" })).toHaveLength(1);
    // Nothing is dropped unseen: the owner is told what was already listed.
    expect(screen.getByText("Already listed: paper.pdf")).toBeTruthy();
    // Removing a file clears the line, which would no longer be true.
    fireEvent.click(screen.getByRole("button", { name: "Remove paper.pdf" }));
    expect(screen.queryByText("Already listed: paper.pdf")).toBeNull();
    fireEvent.change(input, { target: { files: [file] } });
    // The same file twice in one choice is listed once too.
    const other = new File(["%PDF-1.7"], "notes.pdf", { type: "application/pdf", lastModified: 2 });
    fireEvent.change(input, { target: { files: [other, other] } });
    expect(screen.getAllByRole("button", { name: "Remove notes.pdf" })).toHaveLength(1);
  });

  it("names a link that is kept already, with its shelf and a way to it, before Save (#881)", async () => {
    const onClose = vi.fn();
    const api = {
      checkLinks: vi.fn(async (urls: string[]) => ({
        links: urls.map((url) => ({
          url,
          source: null,
          ...(url.endsWith("/kept")
            ? { kept: { id: "i7", title: "An old friend", shelf: "stacks" as const } }
            : {}),
        })),
      })),
      save: vi.fn(async () => ({ id: "i8", type: "article", status: "queued", shelf: "reading" })),
    } as unknown as Api;
    render(<AddDialog api={api} onClose={onClose} />);
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "example.com/kept" } });
    const row = (await screen.findByText(/^Already in your library, in the Archive\./)).closest(
      "li",
    );
    expect(within(row as HTMLElement).queryByRole("combobox")).toBeNull();
    const open = within(row as HTMLElement).getByRole("link", { name: "Open it: An old friend" });
    expect(open.getAttribute("href")).toBe("/items/i7");
    // There is nothing for Save to do.
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    // With a new one beside it, Save saves that one, and leads to it.
    fireEvent.change(field, { target: { value: "example.com/kept\nexample.com/new" } });
    await waitFor(() => expect(screen.queryByText("Checking…")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(/^Saved 1 item\./);
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(api.save).toHaveBeenCalledWith("https://example.com/new");
    expect(document.activeElement).toBe(field);
    const made = screen.getByRole("link", { name: "Open it" });
    expect(made.getAttribute("href")).toBe("/items/i8");
    fireEvent.click(made);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("says why Save is off when what was typed holds no address (#882)", () => {
    render(<AddDialog api={{} as Api} onClose={() => undefined} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "A good essay." } });
    screen.getByText("No link found. An address looks like example.com/page.");
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("refuses a file that is too large as it is chosen, by name (#885)", () => {
    const upload = vi.fn();
    render(<AddDialog api={{ upload } as unknown as Api} onClose={() => undefined} />);
    const large = new File(["x"], "atlas.pdf", { type: "application/pdf" });
    Object.defineProperty(large, "size", { value: 120 * 1024 * 1024 });
    fireEvent.change(screen.getByLabelText("Choose PDF, EPUB or text files"), {
      target: { files: [large] },
    });
    screen.getByText(
      "Too large: a PDF can be at most 80 MB, an EPUB 95 MB and a text 10 MB. Skipped atlas.pdf.",
    );
    expect(screen.queryByRole("list", { name: "Files to add" })).toBeNull();
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
