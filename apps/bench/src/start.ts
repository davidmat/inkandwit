/**
 * Building a run's plan from a request, for the New run form and for the "Bench run" GitHub
 * workflow, which starts a run by triggering the Workflow with the request (decision 337).
 */
import { settingOf, WORKLOAD_KIND, WORKLOADS, type WorkloadConfig } from "@library/ai";
import type { AiCatalogueModel } from "@library/schema";
import { z } from "zod";
import type { BenchWorkload, Dataset } from "./cases";
import { type BenchConfig, eurToMicro } from "./config";
import {
  benchOf,
  type Candidate,
  candidatesFor,
  catalogueSetting,
  type Plan,
  parseTyped,
  typedSetting,
} from "./plan";
import { documentsCost, highestCost } from "./reserve";
import { hasScorer } from "./scoring";

/** What starts a run: per workload, catalogue model names and typed-in `name in out` lines. */
export interface RunRequest {
  workloads: Partial<Record<string, { models: string[]; typed: string }>>;
  budgetEur: number;
  judged: boolean;
  /** Asks for a summary in two calls, as shared work would (decision 999, #554). */
  summaryInTwo?: boolean | undefined;
  /**
   * Another judge for this run, as a typed line `provider/model in out` (#579). A run is compared
   * only with runs of the same judge, and a judge should not be of the vendor it judges.
   */
  judge?: string | undefined;
}

/**
 * A request as the "Bench run" workflow sends it, typed by hand: models and typed lines may be
 * left out (#280).
 */
export const RunRequestInput = z
  .object({
    workloads: z.partialRecord(
      z.enum(WORKLOADS),
      z
        .object({
          models: z.array(z.string()).default([]),
          typed: z.string().default(""),
        })
        .strict(),
    ),
    budgetEur: z.number().positive().finite(),
    judged: z.boolean().default(false),
    summaryInTwo: z.boolean().optional(),
    judge: z.string().optional(),
  })
  .strict();

/** Most cases one run may have: each is a Workflow step, and an instance allows 25,000. */
export const MAX_RUN_CASES = 20_000;

export interface Planned {
  plan: Plan;
  casesTotal: number;
  estimate: { workload: string; candidates: number; cases: number; highest: number }[];
  errors: string[];
}

export async function planRun(input: {
  request: RunRequest;
  base: WorkloadConfig;
  catalogue: AiCatalogueModel[];
  bench: BenchConfig;
  dataset: <W extends BenchWorkload>(workload: W) => Promise<Dataset<W>>;
  monthLeft: number;
}): Promise<Planned> {
  const { request, base, catalogue } = input;
  const errors: string[] = [];
  const workloads = Object.keys(request.workloads);
  if (!workloads.length) errors.push("Pick at least one workload.");
  if (!Number.isFinite(request.budgetEur) || request.budgetEur <= 0)
    errors.push("Give the run a budget above zero.");
  else if (eurToMicro(request.budgetEur) > input.monthLeft)
    errors.push(
      `The budget is more than is left this month (€${(input.monthLeft / 1e6).toFixed(2)}).`,
    );

  // The run's own judge, when it names one: exactly one line, and only for a judged run.
  const named = parseTyped(request.judge);
  errors.push(...named.errors.map((e) => `judge: ${e}`));
  if (named.models.length > 1) errors.push("judge: name one model.");
  if (named.models.length && !request.judged) errors.push("judge: the run is not judged.");
  const ownJudge = request.judged ? named.models[0] : undefined;
  const bench = benchOf(input.bench, { ...(ownJudge ? { judge: ownJudge } : {}) });
  const plan: Plan = {
    workloads: {},
    base,
    datasets: {},
    judged: request.judged,
    judgeModel: request.judged ? bench.judge.model : null,
    ...(ownJudge ? { judge: ownJudge } : {}),
    ...(request.summaryInTwo ? { summaryInTwo: true } : {}),
  };
  const estimate: Planned["estimate"] = [];
  let casesTotal = 0;
  for (const name of workloads) {
    if (!hasScorer(name)) {
      errors.push(`There is no workload called ${name}.`);
      continue;
    }
    const workload: BenchWorkload = name;
    const asked = request.workloads[name] ?? { models: [], typed: "" };
    const current = settingOf(base, workload);
    const picks = [];
    for (const model of asked.models) {
      const entry = catalogue.find((m) => m.model === model && m.kind === WORKLOAD_KIND[workload]);
      const setting = entry
        ? catalogueSetting(current, entry as AiCatalogueModel & Record<string, unknown>)
        : null;
      if (setting) picks.push(setting);
      else
        errors.push(
          `${workload}: ${model} is not in the catalogue as a ${WORKLOAD_KIND[workload]} model; type it with its price.`,
        );
    }
    const typed = parseTyped(asked.typed);
    errors.push(...typed.errors.map((e) => `${workload}: ${e}`));
    for (const t of typed.models) {
      try {
        picks.push(typedSetting(current, t.model, t.price));
      } catch {
        errors.push(
          `${workload}: ${t.model} cannot be used as a ${WORKLOAD_KIND[workload]} model.`,
        );
      }
    }
    const candidates: Candidate[] = candidatesFor(workload, current, picks);
    const dataset = await input.dataset(workload);
    plan.workloads[workload] = candidates;
    plan.datasets[workload] = { version: dataset.version, cases: dataset.cases.length };
    casesTotal += candidates.length * dataset.cases.length;
    let highest = 0;
    // Embedding the documents once per model comes before the cases (#280).
    if (workload === "embed")
      for (const candidate of candidates)
        highest += documentsCost((dataset as Dataset<"embed">).shared, base, candidate.setting);
    for (const candidate of candidates)
      for (const item of dataset.cases)
        highest += highestCost({
          workload,
          case: item,
          shared: dataset.shared,
          base,
          setting: candidate.setting,
          bench,
          judged: request.judged,
          summaryInTwo: request.summaryInTwo,
        });
    estimate.push({
      workload,
      candidates: candidates.length,
      cases: dataset.cases.length,
      highest,
    });
  }
  if (casesTotal > MAX_RUN_CASES)
    errors.push(
      `This run has ${casesTotal} cases; one run may have at most ${MAX_RUN_CASES}. Split it.`,
    );
  return { plan, casesTotal, estimate, errors };
}
