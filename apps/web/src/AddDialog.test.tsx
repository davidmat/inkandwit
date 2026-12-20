// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddDialog } from "./AddDialog";
import type { Api } from "./api";

afterEach(cleanup);

describe("AddDialog", () => {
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
      "/?shelf=reference",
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
});
