// @vitest-environment jsdom
/**
 * Dates and ages are said one way (decision 831, #380). That only `when.tsx` says them is checked
 * in `boundary.test.ts`, which reads the sources.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ago, day, dayHeading, dayInWords, exact, isoDay, monthOf, Time, timeOfDay } from "./when";

afterEach(cleanup);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// A Sunday noon, where the test runs.
const noon = new Date(2026, 11, 20, 12).getTime();

describe("how long ago", () => {
  it("is relative for a week", () => {
    expect(ago(noon - 20_000, noon)).toBe("just now");
    expect(ago(noon - 12 * MINUTE, noon)).toBe("12 min ago");
    expect(ago(noon - 3 * HOUR, noon)).toBe("3 h ago");
    expect(ago(noon - 2 * DAY, noon)).toBe("2 d ago");
    expect(ago(noon - 6 * DAY, noon)).toBe("6 d ago");
  });

  it("is the day after a week, with the year once it is another year's", () => {
    // The review found "20 d ago" beside "Oct 25", which named no year.
    expect(ago(noon - 7 * DAY, noon)).toBe("Dec 13");
    expect(ago(noon - 20 * DAY, noon)).toBe("Nov 30");
    expect(ago(new Date(2025, 9, 25, 9).getTime(), noon)).toBe("Oct 25, 2025");
    // In January, last month is last year.
    expect(ago(new Date(2026, 11, 9, 9).getTime(), new Date(2027, 0, 5, 9).getTime())).toBe(
      "Dec 9, 2026",
    );
  });

  it("calls a moment a little ahead of this clock now, and one further ahead by its day", () => {
    expect(ago(noon + 5 * MINUTE, noon)).toBe("just now");
    expect(ago(noon + 26 * HOUR, noon)).toBe("Dec 21");
  });
});

describe("a day", () => {
  it("is said the same way when it is not an age", () => {
    expect(day(new Date(2026, 11, 27, 9).getTime(), noon)).toBe("Dec 27");
    expect(day(new Date(2027, 0, 8, 9).getTime(), noon)).toBe("Jan 8, 2027");
  });

  it("stays the day it was stored as, wherever the reader is", () => {
    expect(isoDay("2026-12-18", { now: noon })).toBe("Dec 18");
    expect(isoDay("2027-01-08", { now: noon })).toBe("Jan 8, 2027");
    // A day that dates what a source says names its year also when that is this year.
    expect(isoDay("2026-11-20", { now: noon, dated: true })).toBe("Nov 20, 2026");
    for (const not of ["", "tomorrow", "2026-13-40", null, undefined])
      expect(isoDay(not, { now: noon })).toBeNull();
  });

  it("has its month written out in a sentence, as the API writes the same sentences", () => {
    // A stored day or a moment, on the server's day (UTC) wherever the reader is.
    // Day, month, year, as the API writes it, whatever order the reader's own dates have: the
    // sentence is the one Chat and the mail say.
    expect(dayInWords("2027-01-18")).toBe("18 January 2027");
    expect(dayInWords(Date.UTC(2027, 0, 18, 23, 30))).toBe("18 January 2027");
    // A day at most a month away needs no year: the turn of the month.
    expect(dayInWords(Date.UTC(2027, 0, 1), { near: true })).toBe("1 January");
    for (const not of ["soon", "2027-13-45", "", null, undefined, Number.NaN])
      expect(dayInWords(not)).toBeNull();
  });

  it("heads a list as Today, Yesterday or the day by its name", () => {
    expect(dayHeading(noon - 2 * HOUR, noon)).toBe("Today");
    expect(dayHeading(noon - 14 * HOUR, noon)).toBe("Yesterday");
    expect(dayHeading(new Date(2026, 11, 9, 9).getTime(), noon)).toBe("Wednesday, December 9");
    expect(dayHeading(new Date(2025, 11, 9, 9).getTime(), noon)).toBe("Tuesday, December 9, 2025");
  });

  it("has an exact form, a time of day and a month", () => {
    const at = new Date(2026, 11, 9, 7).getTime();
    expect(exact(at)).toBe("Dec 9, 2026, 7:00 AM");
    expect(timeOfDay(at)).toBe("7:00 AM");
    expect(monthOf(at)).toBe("Dec 2026");
  });
});

describe("Time", () => {
  it("says the age, with the exact moment on hover and for a machine", () => {
    const at = noon - 3 * HOUR;
    const { container } = render(<Time at={at} now={noon} className="card-time" />);
    const time = container.querySelector("time");
    expect(time?.textContent).toBe("3 h ago");
    expect(time?.getAttribute("title")).toBe("Dec 20, 2026, 9:00 AM");
    expect(time?.getAttribute("datetime")).toBe(new Date(at).toISOString());
    expect(time?.className).toBe("card-time");
  });

  it("says a day or a time of day when asked, and nothing for what is no date", () => {
    const at = new Date(2026, 11, 27, 9, 30).getTime();
    expect(render(<Time at={at} now={noon} say="day" />).container.textContent).toBe("Dec 27");
    cleanup();
    // The day something was published dates it: with its year, this year too.
    expect(render(<Time at={at} now={noon} say="dated" />).container.textContent).toBe(
      "Dec 27, 2026",
    );
    cleanup();
    expect(render(<Time at={at} say="time" />).container.textContent).toBe("9:30 AM");
    cleanup();
    expect(render(<Time at={Number.NaN} />).container.innerHTML).toBe("");
  });
});
