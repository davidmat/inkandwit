import { describe, expect, it } from "vitest";
import {
  against,
  caseValue,
  compared,
  cutoffOf,
  difference,
  inWords,
  type JudgeCheck,
  judgeNote,
  kindShares,
  median,
  type Scored,
  trusted,
} from "../../src/compare";

const CASES = Array.from({ length: 20 }, (_, i) => `case-${i}`);

function rows(
  modelKey: string,
  score: (i: number) => number,
  more: (i: number) => Partial<Scored> = () => ({}),
): Scored[] {
  return CASES.map((caseId, i) => ({
    modelKey,
    caseId,
    status: "ok",
    score: score(i),
    checks: null,
    judged: false,
    costMicroEur: 100,
    latencyMs: 1_000,
    ...more(i),
  }));
}

const plain = { asked: false, check: null };
const relied: JudgeCheck = { planted: 6, caught: 6, missed: [] };

describe("two models on the same cases (#1051)", () => {
  it("are tied when they differ by a thousandth, and neither is best", () => {
    const c = compared(
      [...rows("a", (i) => 0.94 + (i % 2) * 0.01), ...rows("b", (i) => 0.941 + (i % 2) * 0.01)],
      ["a", "b"],
      plain,
    );
    expect(c.standings.map((s) => s.best)).toEqual([false, false]);
    expect(against(c, "b", "a")).toBe("tied: these 20 cases show no difference");
  });

  it("are tied when one case makes the whole difference", () => {
    const c = compared(
      [...rows("a", () => 0.9), ...rows("b", (i) => (i === 0 ? 0 : 0.9))],
      ["a", "b"],
      plain,
    );
    expect(c.standings.some((s) => s.best)).toBe(false);
  });

  it("differ clearly with an interval and the cases won, the better one best", () => {
    const c = compared(
      [
        ...rows("a", (i) => 0.5 + (i % 5) * 0.05),
        ...rows(
          "b",
          (i) => 0.7 + (i % 3) * 0.05,
          () => ({ costMicroEur: 5 }),
        ),
      ],
      ["a", "b"],
      plain,
    );
    expect(c.standings.find((s) => s.modelKey === "b")?.best).toBe(true);
    expect(c.standings.find((s) => s.modelKey === "a")?.best).toBe(false);
    expect(against(c, "b", "a")).toMatch(
      /^better on \d+ of 20 cases, by 0\.1\d\d ± 0\.0\d\d; 95% cheaper$/,
    );
    expect(against(c, "a", "b")).toMatch(/^worse on \d+ of 20 cases, .*; 20\.0 times the cost$/);
  });

  it("are compared only where both were measured, and always with the same answer", () => {
    const a = rows("a", () => 1);
    const b = rows(
      "b",
      () => 0,
      (i) => (i < 4 ? { status: "unavailable" } : { score: 0.5 }),
    );
    const d = difference(a, b, "plain");
    expect(d).toMatchObject({ cases: 16, mean: 0.5, won: 16, lost: 0, tied: false });
    expect(difference(a, b, "plain")).toEqual(d);
    expect(difference(a.slice(0, 3), a.slice(0, 3), "plain").tied).toBe(true);
    expect(inWords(difference(a.slice(0, 4), b.slice(0, 4), "plain"))).toContain("tied");
  });

  it("have a median time that one slow case does not pull", () => {
    const c = compared(
      rows(
        "a",
        () => 1,
        (i) => ({ latencyMs: i === 0 ? 100_000 : 1_000 }),
      ),
      ["a"],
      plain,
    );
    expect(c.standings[0]).toMatchObject({ medianMs: 1_000, meanMs: 5_950, best: false });
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe("a judged workload (#1048)", () => {
  /** Checks 1 on every case; a verdict of 0.5 (so 0.75 in all) where `i` passes. */
  const half = (key: string, has: (i: number) => boolean) =>
    rows(
      key,
      (i) => (has(i) ? 0.75 : 1),
      (i) => ({ checks: 1, judged: has(i) }),
    );

  it("has a judged mean over the cases with a verdict, and no checks-only score inside it", () => {
    const c = compared(
      half("a", (i) => i < 10),
      ["a"],
      { asked: true, check: relied },
    );
    expect(c.basis).toBe("checks");
    expect(c.standings[0]).toMatchObject({
      settled: 10,
      judged: 0.75,
      judgedCases: 10,
      checks: 1,
      score: 1,
    });
    expect(judgeNote(c)).toContain("no verdict on 10 of 20");
  });

  it("takes the judged mean over the cases every model has a verdict for", () => {
    const c = compared([...half("a", (i) => i < 10), ...half("b", (i) => i >= 5)], ["a", "b"], {
      asked: true,
      check: relied,
    });
    expect(c.standings.map((s) => s.judgedCases)).toEqual([5, 5]);
  });

  it("counts as judged when every answer has a mark; a failed one needs none", () => {
    const all = half("a", () => true);
    all[0] = { ...(all[0] as Scored), status: "failed", judged: false, score: 0, checks: null };
    const c = compared(all, ["a"], { asked: true, check: relied });
    expect(c.basis).toBe("judged");
    expect(c.standings[0]?.score).toBeCloseTo((19 * 0.75) / 20);
    expect(caseValue(all[0] as Scored, "checks")).toBe(0);
    expect(judgeNote(c)).toBeNull();
  });

  it("rests on the checks when the judge gave nothing, or is not to be relied on (#1050)", () => {
    const none = compared(
      half("a", () => false),
      ["a"],
      { asked: true, check: relied },
    );
    expect(none.basis).toBe("checks");
    expect(none.standings[0]?.judged).toBeNull();
    expect(judgeNote(none)).toContain("gave no verdict");
    for (const check of [null, { planted: 6, caught: 3, missed: ["x", "y", "z"] }]) {
      const c = compared(
        half("a", () => true),
        ["a"],
        { asked: true, check },
      );
      expect(c.basis).toBe("checks");
      expect(judgeNote(c)).toMatch(check ? /caught 3 of 6/ : /not tried on planted faults/);
    }
    expect(trusted({ planted: 6, caught: 4, missed: ["x", "y"] })).toBe(true);
  });
});

describe("what a model's own results suggest", () => {
  it("is the cut-off that keeps the right passages of 95% of the queries (#1053)", () => {
    const parts = Array.from({ length: 40 }, (_, i) => ({
      "similarity.relevant.min": 0.5 + i * 0.01,
      "similarity.other.max": 0.4 + i * 0.01,
    }));
    const cut = cutoffOf([...parts, { "similarity.other.max": 0.9 }]);
    expect(cut).toEqual({ minSimilarity: 0.52, under: 2, relevant: 40, over: 29, others: 41 });
    expect(cutoffOf([{ rr: 0 }])).toBeNull();
  });

  it("is how many answers of each kind the app would take, and how many are right (#1054)", () => {
    expect(
      kindShares([
        { accuracy: 1, "asked.related": 2, "sure.related": 1, "right.related": 1 },
        { accuracy: 0, "asked.related": 1, "asked.topic": 1, "sure.topic": 1, "right.topic": 0 },
      ]),
    ).toEqual([
      { kind: "related", asked: 3, sure: 1, right: 1 },
      { kind: "topic", asked: 1, sure: 1, right: 0 },
    ]);
  });
});
