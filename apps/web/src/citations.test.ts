import { describe, expect, it } from "vitest";
import { citationKeys, numberable, withMarks, withNumbers } from "./citations";

const keys = citationKeys([
  { type: "highlight", id: "0a1b-2c3d" },
  { type: "note", id: "n1" },
  { type: "item", id: "i9" },
]);

describe("a draft's marks as numbers (#389)", () => {
  it("shows each mark of a listed source as its number, and stores the mark again", () => {
    const stored =
      "One [highlight:0a1b-2c3d]. Two [note:n1], again [highlight:0a1b-2c3d]. [item:i9]";
    // The space in a number does not break, so no line ends in the middle of a mark.
    const shown =
      "One [source\u00a01]. Two [source\u00a02], again [source\u00a01]. [source\u00a03]";
    expect(withNumbers(stored, keys)).toBe(shown);
    expect(withMarks(shown, keys)).toBe(stored);
    // It is typed as a plain space, and stored as the same mark.
    expect(withMarks(shown.replaceAll("\u00a0", " "), keys)).toBe(stored);
  });

  it("leaves a mark of a source that is not listed, and a number no source has, as they are", () => {
    expect(withNumbers("New [highlight:zz9].", keys)).toBe("New [highlight:zz9].");
    expect(withMarks("See [source 4], [source 0] and [source 01].", keys)).toBe(
      "See [source 4], [source 0] and [source 01].",
    );
    // Such text makes the round trip unchanged, so it can be shown with numbers.
    expect(numberable("See [source 4] and [source 01]. [note:n1]", keys)).toBe(true);
  });

  it("does not number a text that already says a number a source has", () => {
    expect(numberable("See [source 2] below. [note:n1]", keys)).toBe(false);
    expect(numberable("See [source\u00a02] below. [note:n1]", keys)).toBe(false);
    expect(numberable("Nothing typed as a number. [note:n1]", keys)).toBe(true);
    expect(numberable("", [])).toBe(true);
  });

  it("brings every numberable text back exactly as it was stored", () => {
    const texts = [
      "",
      "No marks at all.",
      "[item:i9][item:i9]\n---\n[note:n1] [highlight:unknown] [source 12]",
      "A [link](https://example.com) and [note:n1].",
    ];
    for (const text of texts) {
      expect(numberable(text, keys)).toBe(true);
      expect(withMarks(withNumbers(text, keys), keys)).toBe(text);
    }
  });
});
