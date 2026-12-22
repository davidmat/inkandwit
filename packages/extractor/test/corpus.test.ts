/**
 * The corpus suite from docs/test-corpus.md: CI fails when the corpus-wide average of any measure
 * misses its target, or when a page in corpus/baseline.json stops passing. Pages listed in
 * corpus/pending.json are scored but left out of the averages until they pass (decision 136).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { TARGETS } from "../src/scoring";
import {
  averages,
  corpusPages,
  type PageResult,
  readBaseline,
  readPending,
  scoreCorpusPage,
} from "./corpus-pages";

const results: PageResult[] = [];

describe("extraction corpus", () => {
  beforeAll(async () => {
    for (const slug of corpusPages()) results.push(await scoreCorpusPage(slug));
  }, 600_000);

  it("has at least 150 pages", () => {
    expect(results.length).toBeGreaterThanOrEqual(150);
  });

  it("lists only failing pages as pending", () => {
    const pending = readPending();
    const passingPending = pending.filter((slug) => results.find((r) => r.slug === slug)?.passed);
    expect(passingPending, "these pages pass now: remove them from corpus/pending.json").toEqual(
      [],
    );
    expect(pending.filter((slug) => !results.some((r) => r.slug === slug))).toEqual([]);
  });

  it("meets every corpus-wide target", () => {
    const pending = new Set(readPending());
    const avg = averages(results.filter((r) => !pending.has(r.slug)));
    expect(avg.recall).toBeGreaterThanOrEqual(TARGETS.recall);
    expect(avg.leakage).toBeLessThanOrEqual(TARGETS.leakage);
    expect(avg.codeFidelity).toBeGreaterThanOrEqual(TARGETS.codeFidelity);
    expect(avg.structure).toBeGreaterThanOrEqual(TARGETS.structure);
  });

  it("finds every page's videos, recordings and embeds, and no others", () => {
    const pending = new Set(readPending());
    const wrong = results
      .filter((r) => !pending.has(r.slug) && !r.media.passed)
      .map(({ slug, media }) => ({ slug, expected: media.expected, found: media.found }));
    expect(wrong).toEqual([]);
  });

  it("keeps every baseline page passing", () => {
    const baseline = readBaseline();
    expect(baseline.length).toBeGreaterThan(0);
    const regressed = baseline.filter((slug) => !results.find((r) => r.slug === slug)?.passed);
    expect(regressed).toEqual([]);
  });
});
