import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Announcer, announce, clearSaid, Status } from "./announce";
import { arrived } from "./arrive";
import { usePageTitle, usePlaceTitle } from "./title";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  clearSaid();
  vi.useRealTimers();
});

function App({ place, name }: { place: string; name?: string | null }) {
  usePlaceTitle(place);
  usePageTitle(name);
  return (
    <>
      <nav>
        <a href="/chat">Chat</a>
      </nav>
      <main id="content" tabIndex={-1}>
        <a href="/items/i1">In the page</a>
        <div className="notices">
          <a href="/items/i2">Open it</a>
        </div>
      </main>
      <Announcer />
    </>
  );
}

const region = () => screen.getByRole("status", { name: "Where you are" });
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const go = (from: string | undefined, to: string) =>
  act(() =>
    arrived({
      ...(from === undefined ? {} : { fromLocation: { pathname: from } }),
      toLocation: { pathname: to },
    }),
  );

describe("a move to another screen (#861)", () => {
  it("puts the keyboard on the page, unless the page kept it", () => {
    render(<App place="Chat" />);
    const link = screen.getByRole("link", { name: "Chat" });
    link.focus();
    // The first screen, and a change of query alone, leave it.
    go(undefined, "/chat");
    go("/chat", "/chat");
    expect(document.activeElement).toBe(link);
    go("/", "/chat");
    expect(document.activeElement?.id).toBe("content");
    const inPage = screen.getByRole("link", { name: "In the page" });
    inPage.focus();
    go("/periodicals", "/periodicals/entries/e1");
    expect(document.activeElement).toBe(inPage);
    // A notice's link led here; the notice is no part of the page.
    screen.getByRole("link", { name: "Open it" }).focus();
    go("/", "/items/i2");
    expect(document.activeElement?.id).toBe("content");
  });

  it("says the place once, with the name of what is there when that is known", async () => {
    const view = render(<App place="Reading" />);
    go(undefined, "/");
    await pass(1000);
    expect(region().textContent).toBe("");
    view.rerender(<App place="Chat" />);
    go("/", "/chat");
    await pass(1000);
    expect(region().textContent).toBe("Chat");
    // An item whose name comes later.
    view.rerender(<App place="Library" />);
    go("/chat", "/items/i1");
    await pass(1000);
    expect(region().textContent).toBe("Library");
    view.rerender(<App place="Library" name="On undo" />);
    expect(region().textContent).toBe("On undo · Library");
    // It is said once: a name that changes afterwards was typed.
    view.rerender(<App place="Library" name="On undo and redo" />);
    expect(region().textContent).toBe("On undo · Library");
  });

  it("does not say a tab or a filter of the same screen", async () => {
    const view = render(<App place="Reading" />);
    go("/chat", "/");
    await pass(1000);
    expect(region().textContent).toBe("Reading");
    go("/", "/");
    view.rerender(<App place="Reading" name="Archive" />);
    await pass(1000);
    expect(document.title).toContain("Archive");
    expect(region().textContent).toBe("Reading");
  });
});

describe("what is said aloud (#863)", () => {
  const done = () => screen.getByRole("status", { name: "What was done" });

  it("is said in a region that was there before, and the same words twice are two changes", () => {
    render(<Announcer />);
    const before = done();
    expect(before.textContent).toBe("");
    act(() => announce("Saved."));
    const first = before.textContent;
    act(() => announce("Saved."));
    expect(done()).toBe(before);
    expect(before.textContent?.replace("\u200b", "")).toBe("Saved.");
    expect(before.textContent).not.toBe(first);
  });

  it("is given the words of a line that comes into the page with them, once", () => {
    const page = (words: string | null) => (
      <>
        {words ? <Status>{words}</Status> : null}
        <Announcer />
      </>
    );
    const view = render(page(null));
    view.rerender(page("Offline copies removed."));
    expect(done().textContent).toBe("Offline copies removed.");
    // The line itself is not read a second time.
    const line = screen.getAllByText("Offline copies removed.")[0];
    expect(line?.getAttribute("aria-live")).toBe("off");
    const said = done().textContent;
    view.rerender(page("Offline copies removed."));
    expect(done().textContent).toBe(said);
  });
});
