import { countWords, timeLeft, WORDS_A_MINUTE } from "@library/reader";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadingPosition } from "./ReadingPosition";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the reader's position (#375)", () => {
  it("counts the words of a text, also where words are written without spaces", () => {
    expect(countWords("")).toBe(0);
    expect(countWords("Adding numbers is the oldest program there is.")).toBe(8);
    expect(countWords("  one\n\ntwo\tthree — four… ")).toBe(4);
    // Japanese has no spaces: its words are counted, not the one run of characters.
    expect(countWords("私は図書館で本を読みます。")).toBeGreaterThan(3);
  });

  it("says how long the rest takes, in minutes, and nothing where that says nothing", () => {
    const words = WORDS_A_MINUTE * 12;
    expect(timeLeft(words, 0)).toBe("12 min left");
    expect(timeLeft(words, 0.5)).toBe("6 min left");
    // Part of a minute is a minute: "0 min left" is never said before the end.
    expect(timeLeft(words, 0.99)).toBe("1 min left");
    expect(timeLeft(words, 1)).toBeNull();
    // A text that takes under a minute from start to end has no time to tell.
    expect(timeLeft(WORDS_A_MINUTE - 1, 0)).toBeNull();
    expect(timeLeft(WORDS_A_MINUTE * 90, 0)).toBe("1 h 30 min left");
    expect(timeLeft(WORDS_A_MINUTE * 120, 0)).toBe("2 h left");
  });

  it("follows the page as it scrolls, and as the text grows under the reader", async () => {
    vi.stubGlobal("innerHeight", 800);
    const article = createRef<HTMLDivElement>();
    // The text is 4,000 pixels long, and the window shows its first 800.
    let box = { top: 0, height: 4000 };
    render(
      <>
        <div
          ref={(node) => {
            article.current = node;
            if (node) node.getBoundingClientRect = () => box as DOMRect;
          }}
        />
        <ReadingPosition article={article} words={WORDS_A_MINUTE * 10} drawn={1} />
      </>,
    );
    const line = screen.getByRole("progressbar", { name: "Read so far" });
    const fill = line.firstElementChild as HTMLElement;
    expect(line.getAttribute("aria-valuenow")).toBe("20");
    expect(fill.style.width).toBe("20%");
    expect(screen.getByText("8 min left")).toBeTruthy();
    expect(line.getAttribute("aria-valuetext")).toBe("20%, about 8 min left");

    // Scrolled to the middle.
    box = { top: -1200, height: 4000 };
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    await waitFor(() => expect(line.getAttribute("aria-valuenow")).toBe("50"));
    expect(fill.style.width).toBe("50%");
    expect(screen.getByText("5 min left")).toBeTruthy();

    // At the end the line is full, and there is no time left to tell.
    box = { top: -3200, height: 4000 };
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    await waitFor(() => expect(line.getAttribute("aria-valuenow")).toBe("100"));
    expect(screen.queryByText(/min left/)).toBeNull();
    expect(line.getAttribute("aria-valuetext")).toBe("100%");
  });
});
