/**
 * Building a run's plan from a request, for the New run form and for the "Bench run" GitHub
 * workflow, which starts a run by triggering the Workflow with the request (decision 337).
 */
import {
  settingOf,
  WORKLOAD_KIND,
  WORKLOADS,
  type WorkloadConfig,
  type WorkloadSetting,
} from "@library/ai";
import type { AiCatalogueModel } from "@library/schema";
import { z } from "zod";
import type { BenchWorkload, Dataset } from "./cases";
import { type BenchConfig, eurToMicro } from "./config";
import type { PlantedSet } from "./judge";
import {
  benchOf,
  candidatesFor,
  catalogueSetting,
  type Options,
  type Plan,
  parsePick,
  parseTyped,
  typedSetting,
  withCascade,
  withOptions,
} from "./plan";
import { documentsCost, highestCost, judgeCheckCost } from "./reserve";
import { hasScorer, JUDGED } from "./scoring";

/**
 * What starts a run: per workload, models of the catalogue (`<model>` or `<model> effort=low`) and
 * typed-in `name in out` lines, which take the same words after their price. `cascade` tries each
 * model of `relate` through the app's cascade as well.
 */
export interface RunRequest {
  workloads: Partial<Record<string, { models: string[]; typed: string; cascade?: boolean }>>;
  budgetEur: number;
  judged: boolean;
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
          cascade: z.boolean().default(false),
        })
        .strict(),
    ),
    budgetEur: z.number().positive().finite(),
    judged: z.boolean().default(false),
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
  /** The pairs a judge is tried on, for the estimate and the version it is held to. */
  planted: () => Promise<PlantedSet>;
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
    ...(ownJudge ? { judge: { model: ownJudge.model, price: ownJudge.price } } : {}),
  };
  const planted = request.judged ? await input.planted() : null;
  if (planted) plan.judgeVersion = planted.version;
  const estimate: Planned["estimate"] = [];
  let casesTotal = 0;
  for (const name of workloads) {
    if (!hasScorer(name)) {
      errors.push(`There is no workload called ${name}.`);
      continue;
    }
    const workload: BenchWorkload = name;
    const asked = request.workloads[name] ?? { models: [], typed: "" };
    if (asked.cascade && workload !== "relate")
      errors.push(`${workload}: only relate runs through the cascade.`);
    const current = settingOf(base, workload);
    const picks: WorkloadSetting[] = [];
    const pick = (setting: WorkloadSetting, options: Options) => {
      const tried = withOptions(setting, options, current);
      if (typeof tried === "string") errors.push(`${workload}: ${tried}`);
      else picks.push(tried);
    };
    for (const text of asked.models) {
      const { model, options } = parsePick(text);
      if (!options) {
        errors.push(`${workload}: "${text}": after a model's name, write effort=low or as-query.`);
        continue;
      }
      const entry = catalogue.find((m) => m.model === model && m.kind === WORKLOAD_KIND[workload]);
      const setting = entry
        ? catalogueSetting(current, entry as AiCatalogueModel & Record<string, unknown>)
        : null;
      if (setting) pick(setting, options);
      else
        errors.push(
          `${workload}: ${model} is not in the catalogue as a ${WORKLOAD_KIND[workload]} model; type it with its price.`,
        );
    }
    const typed = parseTyped(asked.typed);
    errors.push(...typed.errors.map((e) => `${workload}: ${e}`));
    for (const t of typed.models) {
      try {
        pick(typedSetting(current, t.model, t.price), t);
      } catch {
        errors.push(
          `${workload}: ${t.model} cannot be used as a ${WORKLOAD_KIND[workload]} model.`,
        );
      }
    }
    const own = candidatesFor(workload, current, picks);
    const candidates = asked.cascade && workload === "relate" ? withCascade(own) : own;
    const dataset = await input.dataset(workload);
    plan.workloads[workload] = candidates;
    plan.datasets[workload] = {
      version: dataset.version,
      ...(dataset.prompt ? { prompt: dataset.prompt } : {}),
      cases: dataset.cases.length,
    };
    casesTotal += candidates.length * dataset.cases.length;
    let highest = 0;
    // A judge not yet tried on its planted faults is, before the cases (#1050).
    if (planted && JUDGED.includes(workload))
      highest += judgeCheckCost(
        planted.pairs.filter((p) => p.workload === workload),
        bench.judge.price,
        base.eurPerUsd,
      );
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
