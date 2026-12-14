import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoteEditor } from "./NoteEditor";

afterEach(cleanup);

describe("the note editor", () => {
  it("keeps the field open with what was typed when the save fails, and saves once at a time (#274)", async () => {
    let fail: (e: Error) => void = () => {};
    const onSave = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    render(<NoteEditor note={null} label="Add note" onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Note" }), {
      target: { value: "Worth keeping" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    expect(onSave).toHaveBeenCalledTimes(1);
    fail(new Error("offline"));
    await vi.waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Save note" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect((screen.getByRole("textbox", { name: "Note" }) as HTMLTextAreaElement).value).toBe(
      "Worth keeping",
    );
  });
});
