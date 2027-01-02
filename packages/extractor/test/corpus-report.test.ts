/**
 * Run with `pnpm --filter @library/extractor corpus:report`. Skipped in `pnpm test`.
 * Prints the corpus scores per page. `--write-baseline` records the pages that pass now, so CI
 * fails if any of them stops passing (docs/test-corpus.md). `--verbose <slug>` lists differences.
 */
import { writeFileSync } from "node:fs";
import { it } from "vitest";
import { DETAILS, TARGETS } from "../src/scoring";
import {
  averages,
  baselinePath,
  corpusPages,
  type PageResult,
  readBaseline,
  readPending,
  scoreCorpusPage,
} from "./corpus-pages";

const log = (...parts: unknown[]) =>
  process.stdout.write(
    `${parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p, null, 1))).join(" ")}\n`,
  );
const args = (process.env.CORPUS_REPORT ?? "").split(" ");

it.runIf(process.env.CORPUS_REPORT !== undefined)(
  "corpus report",
  { timeout: 600_000 },
  async () => {
    const verbose = args.includes("--verbose") ? args[args.indexOf("--verbose") + 1] : undefined;
    const results: PageResult[] = [];
    for (const slug of corpusPages()) {
      const result = await scoreCorpusPage(slug);
      results.push(result);
      const f = (n: number) => n.toFixed(3);
      log(
        `${result.passed ? "pass" : "FAIL"}  ${slug.padEnd(38)} recall ${f(result.recall)}  leak ${f(result.leakage)}  code ${f(result.codeFidelity)}  struct ${f(result.structure)}  media ${result.media.passed ? "ok " : "BAD"}  wrong ${Object.keys(result.details).join(",") || "-"}  ${result.extractor}`,
      );
      if (verbose?.split(",").includes(slug)) {
        log(
          "  missing:",
          result.missing.map((t) => t.slice(0, 120)),
        );
        log(
          "  leaked:",
          result.leaked.map((t) => t.slice(0, 120)),
        );
        log("  code:", result.codeMismatches);
        log("  details:", result.details);
        log("  media expected:", result.media.expected, "found:", result.media.found);
      }
    }
    const pending = new Set(readPending());
    const avg = averages(results.filter((r) => !pending.has(r.slug)));
    log("\naverages (pending pages left out)", avg, "targets", TARGETS);
    log("averages (every page)", averages(results));
    log(
      "details right",
      Object.fromEntries(
        DETAILS.map((detail) => [
          detail,
          `${results.filter((r) => !(detail in r.details)).length} of ${results.length}`,
        ]),
      ),
    );
    log(`passing ${results.filter((r) => r.passed).length} of ${results.length}`);
    const regressed = readBaseline().filter(
      (slug) => !results.find((r) => r.slug === slug)?.passed,
    );
    if (regressed.length) log("regressed from baseline:", regressed);
    if (args.includes("--write-baseline")) {
      const passing = results.filter((r) => r.passed).map((r) => r.slug);
      writeFileSync(baselinePath, `${JSON.stringify({ passing }, null, 2)}\n`);
      log(`wrote ${baselinePath}`);
    }
  },
);
