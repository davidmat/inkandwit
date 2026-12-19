/**
 * The activity log by day, with repeats folded (#369). Moments are built in the test's own time
 * zone, since a day is the owner's day.
 */
import type { Activity } from "@library/schema";
import { describe, expect, it } from "vitest";
import { activityDays, commonSummary, dayLabel, FOLD_FROM } from "./activity-days";

const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute).getTime();
const NOW = at(9, 9);

let made = 0;
const change = (over: Partial<Activity>): Activity => ({
  id: `a${++made}`,
  role: "librarian",
  origin: null,
  action: "revise_page",
  targetType: "page",
  targetId: "pg1",
  summary: "Revised “Agent scaffolding”",
  reason: "Upkeep.",
  undoneAt: null,
  createdAt: NOW,
  ...over,
});

describe("the log by day", () => {
  it("names today and yesterday, then the day, and the year once it is another", () => {
    expect(dayLabel(at(9, 0, 5), NOW)).toBe("Today");
    expect(dayLabel(at(8, 23, 55), NOW)).toBe("Yesterday");
    expect(dayLabel(at(7, 12), NOW)).toMatch(/Monday.*7|7.*Monday/);
    expect(dayLabel(at(7, 12), NOW)).not.toMatch(/2026/);
    expect(dayLabel(new Date(2025, 11, 31, 12).getTime(), NOW)).toMatch(/2025/);
    // The first of a month still has a yesterday.
    expect(dayLabel(new Date(2026, 10, 30, 12).getTime(), new Date(2026, 11, 1, 9).getTime())).toBe(
      "Yesterday",
    );
  });

  it("puts ten revisions of one page on one day in one row, where the newest stands (#369)", () => {
    const item = change({
      action: "archive_item",
      targetType: "item",
      targetId: "i1",
      summary: "Archived “Ten predictions”",
      createdAt: at(9, 8),
    });
    const other = change({ targetId: "pg2", summary: "Revised “AI agents”", createdAt: at(9, 6) });
    const revisions = Array.from({ length: 10 }, (_, i) =>
      change({
        summary: `Revised “Agent scaffolding” (${["Tools", "Memory", "Planning"][i % 3]})`,
        createdAt: at(9, 7, 0) - i * 30 * 60_000,
      }),
    );
    const earlier = change({ createdAt: at(8, 22) });
    // Newest first, as the API lists them.
    const log = [item, ...revisions, other, earlier].sort((a, b) => b.createdAt - a.createdAt);
    const days = activityDays(log, NOW);
    expect(days.map((d) => d.label)).toEqual(["Today", "Yesterday"]);
    const [today, yesterday] = days;
    expect(today?.groups.map((g) => [g.summary, g.changes.length])).toEqual([
      ["Archived “Ten predictions”", 1],
      ["Revised “Agent scaffolding”", 10],
      ["Revised “AI agents”", 1],
    ]);
    // Newest first inside the row, each still its own change.
    expect(today?.groups[1]?.changes.map((c) => c.id)).toEqual(revisions.map((c) => c.id));
    // Yesterday's revision of the same page is another day's row.
    expect(yesterday?.groups.map((g) => g.changes.length)).toEqual([1]);
  });

  it("leaves two of a kind as two rows, each where it stood", () => {
    expect(FOLD_FROM).toBe(3);
    const first = change({ createdAt: at(9, 8) });
    const between = change({
      targetId: "pg2",
      summary: "Revised “AI agents”",
      createdAt: at(9, 7),
    });
    const second = change({ createdAt: at(9, 6) });
    const [today] = activityDays([first, between, second], NOW);
    expect(today?.groups.map((g) => g.changes[0]?.id)).toEqual([first.id, between.id, second.id]);
    expect(today?.groups.every((g) => g.changes.length === 1)).toBe(true);
  });

  it("folds only the same change to the same thing", () => {
    const changes = [
      change({ createdAt: at(9, 8) }),
      change({ action: "create_page", createdAt: at(9, 7) }),
      change({ targetId: "pg2", createdAt: at(9, 6) }),
      change({ createdAt: at(9, 5) }),
    ];
    const [today] = activityDays(changes, NOW);
    expect(today?.groups).toHaveLength(4);
  });
});

describe("what folded changes have in common", () => {
  it("is what their lines share, cut at a whole word", () => {
    expect(
      commonSummary([
        "Revised “Agent scaffolding” (Tools)",
        "Revised “Agent scaffolding” (Memory)",
        "Revised “Agent scaffolding”",
      ]),
    ).toBe("Revised “Agent scaffolding”");
    expect(
      commonSummary([
        "Revised “Agent scaffolding” (Tools)",
        "Revised “Agent scaffolding” (Tooling)",
      ]),
    ).toBe("Revised “Agent scaffolding”");
    expect(commonSummary(["Tagged “Queues” local-first", "Tagged “Queues” sync"])).toBe(
      "Tagged “Queues”",
    );
  });

  it("is the newest line when they share too little to say what was done", () => {
    expect(commonSummary(["Revised “Agents”", "Rewrote the lead of “Agents”"])).toBe(
      "Revised “Agents”",
    );
    expect(commonSummary(["Same line", "Same line", "Same line"])).toBe("Same line");
    // A page renamed that day: half a name in quotation marks is never shown.
    expect(commonSummary(["Revised “Agent scaffolding”", "Revised “Agent design”"])).toBe(
      "Revised “Agent scaffolding”",
    );
  });
});
