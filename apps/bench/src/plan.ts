/**
 * A run's plan: the workloads it tries, the candidates on each, the app's configuration when it
 * started and the dataset versions it scores against (decision 333).
 */
import {
  EFFORTS,
  type Effort,
  QUERY_INSTRUCTION,
  takesEffort,
  WORKLOAD_KIND,
  type WorkloadConfig,
  WorkloadSetting,
} from "@library/ai";
import { z } from "zod";
import type { BenchWorkload } from "./cases";

export const Candidate = z.object({
  /**
   * Unique within the workload: the model's name with its level (`provider/model (low)`), and with
   * `#2` and on when the same one is tried twice.
   */
  key: z.string().min(1),
  setting: WorkloadSetting,
  /** The model the workload uses in the app now. */
  baseline: z.boolean(),
  /** `relate` only: tried through the app's cascade, its decision model in front (#1054). */
  cascade: z.boolean().optional(),
});
export type Candidate = z.infer<typeof Candidate>;

export interface Plan {
  workloads: Partial<Record<BenchWorkload, Candidate[]>>;
  /** The app's effective configuration when the run started (BenchService.configuration). */
  base: WorkloadConfig;
  datasets: Partial<Record<BenchWorkload, Measure & { cases: number }>>;
  judged: boolean;
  /** The judge's model when the run is judged: scores are compared only with the same judge. */
  judgeModel: string | null;
  /**
   * The judge of this run alone, when its request named one in place of the configured judge
   * (#579): the run holds and books the judge's calls at this price.
   */
  judge?: { model: string; price: { input: number; output: number } };
  /** The version of the planted pairs, rubrics and judge's prompt the judge is held to (#1050). */
  judgeVersion?: string;
}

/**
 * What a workload's scores in this run are comparable by: the dataset's version and the prompt's
 * fingerprint, and the judge where the scores hold its marks.
 */
export function scoringVersion(plan: Plan, workload: BenchWorkload, judged: boolean): string {
  const { version = "unknown", prompt } = plan.datasets[workload] ?? {};
  const asked = prompt ? `${version}+${prompt}` : version;
  return judged && plan.judgeModel ? `${asked}/${plan.judgeModel}` : asked;
}

/** What a workload is measured with today. */
export interface Measure {
  version: string;
  prompt?: string;
}

/**
 * Whether a run asked this workload as the app does today. Only then does a score say how a model
 * does in the app, so only then may it be made the default (#1052). A run from before prompts
 * had a fingerprint did not say.
 */
export const asksAsTheApp = (
  plan: Plan,
  workload: BenchWorkload,
  today: Measure | undefined,
): boolean => !!today?.prompt && plan.datasets[workload]?.prompt === today.prompt;

/** What the Workloads page says beside a score's version. */
export function versionNote(plan: Plan, workload: BenchWorkload, today: Measure): string {
  const notes = [
    ...(asksAsTheApp(plan, workload, today) ? [] : ["older prompt"]),
    ...(plan.datasets[workload]?.version === today.version ? [] : ["older dataset"]),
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
  // A cut-off and an instruction are measured with one model and say nothing of another.
  const {
    minSimilarity: _m,
    queryInstruction: _q,
    queryMinSimilarity: _s,
    ...shape
  } = current as Record<string, unknown>;
  return WorkloadSetting.parse({ ...shape, model, price });
}

/** How a model is tried, written after its name: `effort=low`, or `as-query` for an embedding. */
export interface Options {
  effort?: Effort;
  asQuery?: boolean;
}

/** Reads the words after a model's name; null when one of them is not an option. */
function parseOptions(words: string[]): Options | null {
  const options: Options = {};
  for (const word of words) {
    const effort = EFFORTS.find((e) => word === `effort=${e}`);
    if (effort) options.effort = effort;
    else if (word === "as-query") options.asQuery = true;
    else return null;
  }
  return options;
}

/** A pick of the catalogue: the model's name, and how to try it. */
export function parsePick(pick: string): { model: string; options: Options | null } {
  const [model = "", ...words] = pick.trim().split(/\s+/);
  return { model, options: parseOptions(words) };
}

/**
 * A setting tried as its options say; a string when the model cannot be. The model in use, picked
 * without a level, is the one in use: it is not paid for twice.
 */
export function withOptions(
  setting: WorkloadSetting,
  options: Options,
  current: WorkloadSetting,
): WorkloadSetting | string {
  if (options.effort && !(setting.kind === "chat" && takesEffort(setting.model)))
    return `${setting.model} takes no level of thinking.`;
  if (options.asQuery && !(setting.kind === "embedding" && setting.protocol === "workers-ai"))
    return `${setting.model} cannot be told that a text is a search.`;
  if (options.asQuery)
    return { ...setting, queryInstruction: QUERY_INSTRUCTION } as WorkloadSetting;
  if (setting.kind !== "chat") return setting;
  const effort =
    options.effort ??
    (current.kind === "chat" && current.model === setting.model ? current.effort : undefined);
  return effort ? { ...setting, effort } : setting;
}

export interface TypedModel extends Options {
  model: string;
  price: { input: number; output: number };
}

/**
 * Reads `name input output` lines: one typed-in model per line, prices in dollars per million, with
 * how to try it after them (`effort=low`, `as-query`).
 */
export function parseTyped(text: string | undefined): {
  models: TypedModel[];
  errors: string[];
} {
  const models: TypedModel[] = [];
  const errors: string[] = [];
  for (const raw of (text ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const words = line.split(/\s+/);
    const first = words.findIndex((w) => w === "as-query" || w.startsWith("effort="));
    const [model, input, output, ...rest] = first < 0 ? words : words.slice(0, first);
    const options = first < 0 ? {} : parseOptions(words.slice(first));
    const price = { input: Number(input), output: Number(output ?? 0) };
    if (
      !model ||
      !options ||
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
    models.push({ model, price, ...options });
  }
  return { models, errors };
}

/**
 * A setting as text with its keys sorted, so the same setting built in another order matches. Its
 * fallback is left out: a candidate is tried without one, so the model in use would run twice.
 */
function sameness(setting: WorkloadSetting): string {
  const alone = { ...setting, fallback: undefined, chatEffort: undefined };
  return JSON.stringify(alone, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

/** A candidate's name on the pages: its model, and how it is tried where that is a choice. */
export function nameOf(setting: WorkloadSetting): string {
  if (setting.kind === "chat" && setting.effort) return `${setting.model} (${setting.effort})`;
  if (setting.kind === "embedding" && setting.queryInstruction)
    return `${setting.model} (as query)`;
  return setting.model;
}

/** Each candidate once more through the app's cascade, for `relate` (#1054). */
export const withCascade = (candidates: Candidate[]): Candidate[] => [
  ...candidates,
  ...candidates.map((c) => ({
    key: `${c.key} · cascade`,
    setting: c.setting,
    baseline: false,
    cascade: true,
  })),
];

/**
 * The setting "Make default" writes for a candidate (#1053). A candidate is tried alone, so what
 * the app adds around a model comes from the setting in use: its fallback, unless the owner
 * drops it, and the level for a Chat answer. An embedding model gets the cut-off its own results
 * gave. They are of searches, so for a model that embeds a search apart it is the searches' own,
 * and the one between two kept texts stays (decision 1980).
 */
export function defaultSetting(
  candidate: WorkloadSetting,
  current: WorkloadSetting,
  choice: { keepFallback: boolean; minSimilarity: number | null },
): WorkloadSetting {
  if (candidate.kind === "embedding")
    return choice.minSimilarity === null
      ? candidate
      : candidate.queryInstruction
        ? { ...candidate, queryMinSimilarity: choice.minSimilarity }
        : { ...candidate, minSimilarity: choice.minSimilarity };
  if (candidate.kind !== "chat" || current.kind !== "chat") return candidate;
  const fallback = choice.keepFallback ? fallbackFor(candidate, current) : null;
  return {
    ...candidate,
    ...(fallback ? { fallback } : {}),
    ...(current.chatEffort && takesEffort(candidate.model)
      ? { chatEffort: current.chatEffort }
      : {}),
  };
}

/** The fallback in use, where it can stand behind this candidate: never the candidate itself. */
export const fallbackFor = (candidate: WorkloadSetting, current: WorkloadSetting): string | null =>
  current.kind === "chat" && current.fallback && current.fallback !== candidate.model
    ? current.fallback
    : null;

/** The candidates for one workload: the current model first, then the picks, without repeats. */
export function candidatesFor(
  workload: BenchWorkload,
  current: WorkloadSetting,
  picks: WorkloadSetting[],
): Candidate[] {
  const out: Candidate[] = [{ key: nameOf(current), setting: current, baseline: true }];
  const seen = new Set([sameness(current)]);
  for (const pick of picks) {
    if (pick.kind !== WORKLOAD_KIND[workload]) continue;
    const id = sameness(pick);
    if (seen.has(id)) continue;
    seen.add(id);
    const name = nameOf(pick);
    let key = name;
    for (let n = 2; out.some((c) => c.key === key); n++) key = `${name}#${n}`;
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
