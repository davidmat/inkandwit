import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyReadingText,
  READING_SIZE_KEY,
  READING_WIDTH_KEY,
  ReadingSetting,
  readReadingText,
} from "./Reading";

afterEach(() => {
  cleanup();
  localStorage.clear();
  delete document.documentElement.dataset.readingSize;
  delete document.documentElement.dataset.readingWidth;
});

describe("the text for reading (decision 834)", () => {
  it("is medium, in narrow lines, until the reader chooses", () => {
    expect(readReadingText()).toEqual({ size: "medium", width: "narrow", pages: "sheet" });
    render(<ReadingSetting />);
    const size = screen.getByRole("radiogroup", { name: "Text size" });
    const lines = screen.getByRole("radiogroup", { name: "Lines" });
    const chosen = (group: HTMLElement) =>
      (within(group).getAllByRole("radio") as HTMLInputElement[])
        .filter((radio) => radio.checked)
        .map((radio) => radio.value);
    expect(chosen(size)).toEqual(["medium"]);
    expect(chosen(lines)).toEqual(["narrow"]);

    // A choice is on the page at once, for every text that is read, and kept on this browser.
    fireEvent.click(within(size).getByRole("radio", { name: "Small" }));
    fireEvent.click(within(lines).getByRole("radio", { name: "Wide" }));
    expect(chosen(size)).toEqual(["small"]);
    expect(chosen(lines)).toEqual(["wide"]);
    expect(document.documentElement.dataset.readingSize).toBe("small");
    expect(document.documentElement.dataset.readingWidth).toBe("wide");
    expect(localStorage.getItem(READING_SIZE_KEY)).toBe("small");
    expect(localStorage.getItem(READING_WIDTH_KEY)).toBe("wide");
    expect(readReadingText()).toEqual({ size: "small", width: "wide", pages: "sheet" });

    // The size is changed alone: the lines stay as chosen.
    fireEvent.click(within(size).getByRole("radio", { name: "Large" }));
    expect(readReadingText()).toEqual({ size: "large", width: "wide", pages: "sheet" });
  });

  it("stores nothing for what the app does by itself, and does not store what it only shows", () => {
    applyReadingText({ size: "large", width: "wide", pages: "sheet" }, { store: false });
    expect(document.documentElement.dataset.readingSize).toBe("large");
    expect(localStorage.getItem(READING_SIZE_KEY)).toBeNull();
    applyReadingText({ size: "large", width: "wide", pages: "sheet" });
    expect(localStorage.getItem(READING_SIZE_KEY)).toBe("large");
    applyReadingText({ size: "medium", width: "narrow", pages: "sheet" });
    expect(localStorage.length).toBe(0);
    expect(document.documentElement.dataset.readingSize).toBeUndefined();
    expect(document.documentElement.dataset.readingWidth).toBeUndefined();
  });
});
