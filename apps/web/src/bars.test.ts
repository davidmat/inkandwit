import { describe, expect, it } from "vitest";
import { type Bars, barsAfter, DOWN, NEAR_END, NEAR_TOP, UP } from "./bars";

/** A page 4,000 pixels long in a window of 800: it scrolls to 3,200. */
const END = 3200;

/** The bars after the page has scrolled through each place in turn. */
function scrolled(places: number[], from: Bars = { away: false, turn: 0 }): Bars {
  return places.reduce((bars, y) => barsAfter(bars, y, END), from);
}

describe("the phone's bars while a page for reading scrolls (decision 789)", () => {
  it("stay near the page's top", () => {
    expect(scrolled([10, 40, NEAR_TOP - 1]).away).toBe(false);
  });

  it("leave once the reader has scrolled down past the top", () => {
    expect(scrolled([40, NEAR_TOP]).away).toBe(true);
    // Further down the page, not on a move of a few pixels.
    const shown: Bars = { away: false, turn: 600 };
    expect(barsAfter(shown, 600 + DOWN, END).away).toBe(false);
    expect(barsAfter(shown, 600 + DOWN + 1, END).away).toBe(true);
  });

  it("come back on the way up, but not for the nudge that re-reads a line", () => {
    const away = scrolled([200, 400, 900]);
    expect(away.away).toBe(true);
    expect(barsAfter(away, 900 - UP, END).away).toBe(true);
    expect(barsAfter(away, 900 - UP - 1, END).away).toBe(false);
  });

  it("measure a turn from where the reader turned, not from where the bars last moved", () => {
    // Down to 900, a nudge up, further down to 1,500, then up: the way up is counted from 1,500.
    const away = scrolled([200, 400, 900, 880, 1500, 1480]);
    expect(away).toEqual({ away: true, turn: 1500 });
    expect(barsAfter(away, 1500 - UP - 1, END).away).toBe(false);
    // And back down: counted from the highest point since they came back.
    const back = scrolled([1400, 1300, 1310], { away: false, turn: 1500 });
    expect(back).toEqual({ away: false, turn: 1300 });
    expect(barsAfter(back, 1300 + DOWN + 1, END).away).toBe(true);
  });

  it("are back at the page's top and at its end, where the next move is in a bar", () => {
    const away = scrolled([200, 400, 900]);
    expect(barsAfter(away, NEAR_TOP - 1, END).away).toBe(false);
    expect(barsAfter(away, END - NEAR_END, END).away).toBe(false);
    // And they do not leave again while the page rests at its end.
    expect(scrolled([END - NEAR_END, END], { away: false, turn: END - 200 }).away).toBe(false);
  });

  it("count a phone's rubber band past either end as that end", () => {
    const away = scrolled([200, 400, 900]);
    expect(barsAfter(away, END + 60, END)).toEqual({ away: false, turn: END });
    expect(barsAfter(away, -40, END)).toEqual({ away: false, turn: 0 });
  });

  it("stay on a page too short to scroll past its top", () => {
    expect(barsAfter({ away: false, turn: 0 }, 60, 60).away).toBe(false);
    expect(barsAfter({ away: false, turn: 0 }, 0, -200).away).toBe(false);
  });
});
