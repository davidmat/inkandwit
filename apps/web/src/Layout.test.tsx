// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NO_ANSWER, NOT_THERE, UNREACHABLE } from "./failures";
import { Dialog, Failure, Menu, menuPlacement } from "./Layout";
import { Notices } from "./Notices";
import { clearNotices, notify } from "./notify";
import { OFFLINE_MESSAGE } from "./offline-rules";

afterEach(cleanup);

function renderMenu(onRename = vi.fn()) {
  render(
    <div>
      <Menu label="More for Notes">
        <button type="button" onClick={onRename}>
          Rename
        </button>
        <button type="button">Delete</button>
      </Menu>
      <p>Outside</p>
    </div>,
  );
  return screen.getByRole("button", { name: "More for Notes" });
}

/** A page whose menu opens a dialog. */
function MenuWithDialog() {
  const [asked, setAsked] = useState(false);
  return (
    <>
      <Menu label="More for Notes">
        <button type="button">Copy link</button>
        <button type="button" onClick={() => setAsked(true)}>
          Rename
        </button>
      </Menu>
      {asked ? (
        <Dialog title="Rename" onClose={() => setAsked(false)}>
          <input aria-label="Name" />
        </Dialog>
      ) : null}
    </>
  );
}

describe("where a menu opens (#370)", () => {
  // A phone 844 tall: the top bar ends at 56 and the tab bar starts at 784.
  const clear = { top: 56, bottom: 784 };

  it("is below its button while it fits there", () => {
    expect(menuPlacement({ top: 300, bottom: 336 }, 240, clear)).toEqual({
      side: "below",
      maxHeight: null,
    });
  });

  it("is above the button of a last row, where the tab bar leaves no room below", () => {
    expect(menuPlacement({ top: 620, bottom: 656 }, 240, clear)).toEqual({
      side: "above",
      maxHeight: null,
    });
  });

  it("takes the larger side and scrolls when it fits on neither", () => {
    // 234 below, 430 above: above, and no taller than the room there.
    expect(menuPlacement({ top: 500, bottom: 536 }, 500, clear)).toEqual({
      side: "above",
      maxHeight: 430,
    });
    expect(menuPlacement({ top: 100, bottom: 136 }, 800, clear)).toEqual({
      side: "below",
      maxHeight: 634,
    });
  });
});

describe("Menu", () => {
  it("opens on its button with the first item focused, and moves with the arrow keys", () => {
    const trigger = renderMenu();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement?.textContent).toBe("Rename");
    fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("Delete");
    fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("Rename");
    fireEvent.keyDown(document, { key: "ArrowUp" });
    expect(document.activeElement?.textContent).toBe("Delete");
  });

  it("passes over a disabled item with the arrow keys (#276)", () => {
    render(
      <Menu label="More for Notes">
        <button type="button">Rename</button>
        <button type="button" disabled>
          Merge
        </button>
        <button type="button">Delete</button>
      </Menu>,
    );
    fireEvent.click(screen.getByRole("button", { name: "More for Notes" }));
    expect(document.activeElement?.textContent).toBe("Rename");
    fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("Delete");
    fireEvent.keyDown(document, { key: "ArrowUp" });
    expect(document.activeElement?.textContent).toBe("Rename");
  });

  it("closes on Escape and gives focus back to its button", () => {
    const trigger = renderMenu();
    fireEvent.click(trigger);
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("closes on a click outside it", () => {
    const trigger = renderMenu();
    fireEvent.click(trigger);
    fireEvent.mouseDown(screen.getByText("Outside"));
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
  });

  // A button that shows and hides a set of ordinary controls, and says so (#379): it promised a
  // menu (`aria-haspopup`) whose items had no menu roles.
  it("says whether it is open and what it opens, and does not call its buttons a menu", () => {
    const trigger = renderMenu();
    expect(trigger.hasAttribute("aria-haspopup")).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const list = document.getElementById(trigger.getAttribute("aria-controls") ?? "");
    expect(list?.contains(screen.getByRole("button", { name: "Rename" }))).toBe(true);
    expect(list?.querySelector("[role]")).toBeNull();
    expect(list?.hasAttribute("role")).toBe(false);
  });

  it("gives the focus back to its button after a choice, and after the dialog it opened (#862)", () => {
    render(<MenuWithDialog />);
    const trigger = screen.getByRole("button", { name: "More for Notes" });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Name"));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("runs an item, then closes", () => {
    const onRename = vi.fn();
    fireEvent.click(renderMenu(onRename));
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  });
});

describe("Failure", () => {
  it("says a failed load as an alert, with Try again", () => {
    const again = vi.fn();
    render(<Failure message={NO_ANSWER} onRetry={again} />);
    const said = screen.getByRole("alert");
    expect(said.textContent).toBe(NO_ANSWER);
    expect(said.parentElement?.className).toBe("failure");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(again).toHaveBeenCalledTimes(1);
  });

  it("says a page that is not kept offline calmly: a status, not an error (#382)", () => {
    const again = vi.fn();
    render(<Failure message={OFFLINE_MESSAGE} onRetry={again} />);
    expect(screen.queryByRole("alert")).toBeNull();
    const said = screen.getByRole("status");
    expect(said.textContent).toBe(OFFLINE_MESSAGE);
    expect(said.parentElement?.className).toBe("failure calm");
    // The same way on once the network is back.
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(again).toHaveBeenCalledTimes(1);
  });

  it("says out of reach as calmly as offline (decision 906)", () => {
    render(<Failure message={UNREACHABLE} onRetry={() => {}} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").parentElement?.className).toBe("failure calm");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("offers the Library, not Try again, for what is not there (decision 906)", () => {
    const again = vi.fn();
    render(<Failure message={NOT_THERE} onRetry={again} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(NOT_THERE);
    // Asking again would find the same nothing.
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByRole("link", { name: "Go to your Library" }).getAttribute("href")).toBe("/");
  });
});

describe("Dialog", () => {
  it("focuses its first field, closes on Escape and gives focus back to the opener", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const onClose = vi.fn();
    const { unmount } = render(
      <Dialog title="Subscribe" onClose={onClose}>
        <input aria-label="Address" />
        <button type="submit">Go</button>
      </Dialog>,
    );
    expect(screen.getByRole("dialog", { name: "Subscribe" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Address"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("puts the page behind it out of reach, and only what is behind the latest one (#865)", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const shut = vi.fn();
    const first = (second: boolean) => (
      <>
        <p>Behind</p>
        <Dialog title="First" onClose={shut}>
          <button type="button">In the first</button>
        </Dialog>
        {second ? (
          <Dialog title="Second" onClose={() => {}}>
            <input aria-label="Name" />
          </Dialog>
        ) : null}
      </>
    );
    const out = (el: Element) => el.closest("[inert]") !== null;
    const { rerender, unmount } = render(first(false));
    expect(out(screen.getByText("Behind"))).toBe(true);
    expect(out(opener)).toBe(true);
    expect(out(screen.getByText("In the first"))).toBe(false);
    rerender(first(true));
    expect(out(screen.getByText("In the first"))).toBe(true);
    expect(out(screen.getByLabelText("Name"))).toBe(false);
    // The keys are the latest one's.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(shut).not.toHaveBeenCalled();
    rerender(first(false));
    expect(out(screen.getByText("In the first"))).toBe(false);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(shut).toHaveBeenCalledTimes(1);
    unmount();
    expect(document.querySelector("[inert]")).toBeNull();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("leaves the notices in reach, so one that comes from the dialog is heard (#863)", async () => {
    const out = (el: Element) => el.closest("[inert]") !== null;
    const page = (more: boolean) => (
      <main>
        <p>The page</p>
        {more ? <p>Drawn since</p> : null}
        <Notices />
        <Dialog title="Rename" onClose={() => {}}>
          <input aria-label="Name" />
        </Dialog>
      </main>
    );
    const { rerender } = render(page(false));
    act(() => void notify({ text: "The name was not saved." }));
    expect(out(screen.getByText("The name was not saved."))).toBe(false);
    expect(out(screen.getByRole("button", { name: "Close the notice" }))).toBe(false);
    expect(out(screen.getByText("The page"))).toBe(true);
    // What the page draws while the dialog is open is behind it as well.
    await act(async () => rerender(page(true)));
    expect(out(screen.getByText("Drawn since"))).toBe(true);
    act(() => clearNotices());
  });

  it("stays open on the Escape that cancels what an input method offers (#864)", () => {
    const onClose = vi.fn();
    render(
      <Dialog title="Subscribe" onClose={onClose}>
        <input aria-label="Address" />
      </Dialog>,
    );
    fireEvent.keyDown(window, { key: "Escape", isComposing: true });
    fireEvent.keyDown(window, { key: "Escape", keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("gives the focus to the page when its opener is gone (#862)", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const page = (open: boolean) => (
      <>
        <main id="content" tabIndex={-1} />
        {open ? (
          <Dialog title="Delete" onClose={() => {}}>
            <button type="button">Delete</button>
          </Dialog>
        ) : null}
      </>
    );
    const { rerender } = render(page(true));
    opener.remove();
    rerender(page(false));
    expect(document.activeElement?.id).toBe("content");
  });

  it("closes on a click on the dimmed page, and on no other (#379)", () => {
    const onClose = vi.fn();
    render(
      <Dialog title="Subscribe" onClose={onClose}>
        <input aria-label="Address" />
      </Dialog>,
    );
    const card = screen.getByRole("dialog", { name: "Subscribe" });
    const backdrop = card.parentElement as HTMLElement;
    // A click in the dialog is the dialog's own.
    fireEvent.mouseDown(card);
    fireEvent.click(card);
    expect(onClose).not.toHaveBeenCalled();
    // A selection dragged out of the field: pressed inside, let go over the dimmed page.
    fireEvent.mouseDown(screen.getByLabelText("Address"));
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
    // Pressed on the dimmed page and let go on the card.
    fireEvent.mouseDown(backdrop);
    fireEvent.click(card);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("holds focus itself until late content arrives, then moves it to the first field", () => {
    const { rerender } = render(
      <Dialog title="Subscribe" onClose={() => {}}>
        <p>Loading…</p>
      </Dialog>,
    );
    expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "Subscribe" }));
    rerender(
      <Dialog title="Subscribe" onClose={() => {}}>
        <input aria-label="Address" />
      </Dialog>,
    );
    expect(document.activeElement).toBe(screen.getByLabelText("Address"));
  });

  it("keeps Tab and Shift+Tab inside", () => {
    render(
      <Dialog title="Subscribe" onClose={() => {}}>
        <input aria-label="Address" />
        <button type="submit">Go</button>
      </Dialog>,
    );
    const close = screen.getByRole("button", { name: "Close" });
    const go = screen.getByRole("button", { name: "Go" });
    go.focus();
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(go);
  });

  it("enters at an end when focus is on the dialog itself, skipping disabled controls", () => {
    render(
      <Dialog title="Subscribe" onClose={() => {}}>
        <input aria-label="Address" />
        <button type="submit">Go</button>
        <input aria-label="Later" disabled />
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "Subscribe" });
    dialog.focus();
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Go" }));
    dialog.focus();
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
  });
});
