/**
 * A run's plan: the workloads it tries, the candidates on each, the app's configuration when it
 * started and the dataset versions it scores against (decision 333).
 */
import { WORKLOAD_KIND, type WorkloadConfig, WorkloadSetting } from "@library/ai";
import { z } from "zod";
import type { BenchWorkload } from "./cases";

export const Candidate = z.object({
  /** Unique within the workload: the model name, with `#2` and on when one is tried twice. */
  key: z.string().min(1),
  setting: WorkloadSetting,
  /** The model the workload uses in the app now. */
  baseline: z.boolean(),
});
export type Candidate = z.infer<typeof Candidate>;

export interface Plan {
  workloads: Partial<Record<BenchWorkload, Candidate[]>>;
  /** The app's effective configuration when the run started (BenchService.configuration). */
  base: WorkloadConfig;
  datasets: Partial<Record<BenchWorkload, { version: string; cases: number }>>;
  judged: boolean;
  /** The judge's model when the run is judged: scores are compared only with the same judge. */
  judgeModel: string | null;
  /**
   * The judge of this run alone, when its request named one in place of the configured judge
   * (#579): the run holds and books the judge's calls at this price.
   */
  judge?: { model: string; price: { input: number; output: number } };
  /**
   * The run asked for each summary in two calls, the item's own part and the owner's, as the app
   * does since decision 1003 and as every run does now. A plan without it is of a run from
   * before, which asked in the one call the app then made: its scores are a version of their own.
   */
  summaryInTwo?: boolean;
}

/** What a workload's scores in this run are comparable by: its dataset version, and its judge. */
export function scoringVersion(
  plan: Plan,
  workload: BenchWorkload,
  judgedWorkloads: readonly string[],
): string {
  const dataset = plan.datasets[workload]?.version ?? "unknown";
  // Another prompt is another thing measured: never a score of the model as the app uses it.
  const version = plan.summaryInTwo && workload === "summarise" ? `${dataset}/${IN_TWO}` : dataset;
  return plan.judged && plan.judgeModel && judgedWorkloads.includes(workload)
    ? `${version}/${plan.judgeModel}`
    : version;
}

/**
 * The mark in a scoring version of a run that asked for summaries in two calls. Every run does
 * since decision 1003, so a summarise score without it is of the one call the app made before.
 */
const IN_TWO = "in-two";

/**
 * Whether a run asked this workload as the app does. Only then does a score say how a model does
 * in the app, so only then may it be made the default (decisions 1000 and 1003): a summarise
 * run from before the app asked in two calls did not.
 */
export const asksAsTheApp = (plan: Plan, workload: BenchWorkload): boolean =>
  workload !== "summarise" || plan.summaryInTwo === true;

/** What the Workloads page says beside a score's version, given the dataset's version of today. */
export function versionNote(version: string, current: string, workload: string): string {
  const [dataset, ...rest] = version.split("/");
  const notes = [
    ...(workload === "summarise" && !rest.includes(IN_TWO)
      ? ["asked in one call, as the app no longer asks"]
      : []),
    ...(dataset === current ? [] : ["older"]),
  ];
  return notes.length ? ` (${notes.join("; ")})` : "";
}

/** A model from the catalogue as a setting of the workload's kind, filled from the current one. */
export function catalogueSetting(
  current: WorkloadSetting,
  entry: { model: string; kind: string; price: { input: number; output: number } } & Record<
    string,
    unknown
  >,
): WorkloadSetting | null {
  if (entry.kind !== current.kind) return null;
  const { label: _l, provider: _p, note: _n, ...fields } = entry;
  const base = current.kind === "chat" ? { kind: "chat" } : current;
  const parsed = WorkloadSetting.safeParse({ ...base, ...fields });
  return parsed.success ? parsed.data : null;
}

/**
 * A typed-in model as a setting of the workload's kind: the name and price from the form, the
 * other fields (request shape) from the setting the workload uses now.
 */
export function typedSetting(
  current: WorkloadSetting,
  model: string,
  price: { input: number; output: number },
): WorkloadSetting {
  if (current.kind === "chat") return { kind: "chat", model, price };
  return WorkloadSetting.parse({ ...current, model, price });
}

/** Reads `name input output` lines: one typed-in model per line, prices in dollars per million. */
export function parseTyped(text: string | undefined): {
  models: { model: string; price: { input: number; output: number } }[];
  errors: string[];
} {
  const models: { model: string; price: { input: number; output: number } }[] = [];
  const errors: string[] = [];
  for (const raw of (text ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const [model, input, output, ...rest] = line.split(/\s+/);
    const price = { input: Number(input), output: Number(output ?? 0) };
    if (
      !model ||
      rest.length ||
      input === undefined ||
      !Number.isFinite(price.input) ||
      !Number.isFinite(price.output) ||
      price.input < 0 ||
      price.output < 0
    ) {
      errors.push(`"${line}": write the model's name, then its price in and out per million`);
      continue;
    }
    models.push({ model, price });
  }
  return { models, errors };
}

/**
 * A setting as text with its keys sorted, so the same setting built in another order matches. Its
 * fallback is left out: a candidate is tried without one, so the model in use would run twice.
 */
function sameness(setting: WorkloadSetting): string {
  const alone = { ...setting, fallback: undefined };
  return JSON.stringify(alone, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

/** The candidates for one workload: the current model first, then the picks, without repeats. */
export function candidatesFor(
  workload: BenchWorkload,
  current: WorkloadSetting,
  picks: WorkloadSetting[],
): Candidate[] {
  const out: Candidate[] = [{ key: current.model, setting: current, baseline: true }];
  const seen = new Set([sameness(current)]);
  for (const pick of picks) {
    if (pick.kind !== WORKLOAD_KIND[workload]) continue;
    const id = sameness(pick);
    if (seen.has(id)) continue;
    seen.add(id);
    let key = pick.model;
    for (let n = 2; out.some((c) => c.key === key); n++) key = `${pick.model}#${n}`;
    out.push({ key, setting: pick, baseline: false });
  }
  return out;
}

/** The bench's configuration as a run uses it: with the run's own judge, when it named one. */
export function benchOf<B extends { judge: { model: string } }>(
  bench: B,
  plan: Pick<Plan, "judge">,
): B {
  return plan.judge ? { ...bench, judge: plan.judge } : bench;
}
