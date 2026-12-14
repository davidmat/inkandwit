// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog, Menu } from "./Layout";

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

  it("runs an item, then closes", () => {
    const onRename = vi.fn();
    fireEvent.click(renderMenu(onRename));
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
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
