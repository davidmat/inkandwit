/**
 * The arithmetic of a comparison (docs/test-bench.md, "Comparing"; #1048, #1051): what each model
 * scored on the cases of a run, and whether two of them differ by more than the set can show. It
 * reads results that are already stored and calls no model. Plain, erasable TypeScript: the report
 * script runs it in Node as it is.
 */

/** One result, as much of it as a comparison needs. */
export interface Scored {
  modelKey: string;
  caseId: string;
  status: "ok" | "failed" | "unavailable";
  score: number;
  /** The checks' part of a judged workload's score; null where no judge has a say. */
  checks: number | null;
  /** Whether the judge gave a verdict. */
  judged: boolean;
  costMicroEur: number;
  latencyMs: number;
}

/**
 * What a workload's scores in a run are made of: `plain`, the checks are the score; `judged`,
 * checks and judge; `checks`, a judged workload whose judge did not mark every case or is not to
 * be relied on, so the checks alone are compared.
 */
export type Basis = "plain" | "judged" | "checks";

export interface Standing {
  modelKey: string;
  cases: number;
  failed: number;
  unavailable: number;
  /** The mean by the run's basis, over the cases that were measured. */
  score: number | null;
  /** The mean of the checks alone, for a workload a judge marks. */
  checks: number | null;
  /** How many measured cases have a verdict, or failed and need none. */
  settled: number;
  /** The mean with the judge's part, over the cases every model has settled. */
  judged: number | null;
  /** How many cases that mean is over. */
  judgedCases: number;
  cost: number;
  meanMs: number | null;
  medianMs: number | null;
  /** Clear of every other model in the run. */
  best: boolean;
}

export interface Difference {
  /** The mean of `a - b` over the cases both answered. */
  mean: number;
  /** An interval that holds the difference 19 times in 20. */
  low: number;
  high: number;
  won: number;
  lost: number;
  cases: number;
  /** This set cannot show a difference between the two. */
  tied: boolean;
}

/** A smaller mean difference than this is never called one, whatever its interval. */
export const LEAST_DIFFERENCE = 0.01;
/** Fewer cases than this show nothing. */
const LEAST_CASES = 5;
const RESAMPLES = 2_000;

const mean = (values: number[]): number | null =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/** A small generator with a fixed start, so the same results always give the same interval. */
function numbers(): () => number {
  let state = 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const measured = (row: Scored) => row.status !== "unavailable";
/** A case that needs nothing more of the judge: it has a verdict, or the model gave no answer. */
const settled = (row: Scored) => row.judged || row.status === "failed";

/** What is compared for one case: a failed one is 0 on every basis. */
export const caseValue = (row: Scored, basis: Basis): number =>
  row.status === "failed" ? 0 : basis === "checks" ? (row.checks ?? row.score) : row.score;

/**
 * The basis of a run's workload. A workload counts as judged only when its judge is to be relied
 * on and marked every case of every model: a mean of judged and unjudged cases mixes two scales.
 */
export function basisOf(rows: Scored[], judge: { asked: boolean; trusted: boolean }): Basis {
  if (!judge.asked) return "plain";
  const counted = rows.filter(measured);
  return judge.trusted && counted.some((r) => r.judged) && counted.every(settled)
    ? "judged"
    : "checks";
}

/** Two sets of results on the same cases, paired case by case. */
export function difference(a: Scored[], b: Scored[], basis: Basis): Difference {
  const others = new Map(b.filter(measured).map((r) => [r.caseId, caseValue(r, basis)]));
  const deltas = a
    .filter((r) => measured(r) && others.has(r.caseId))
    .map((r) => caseValue(r, basis) - (others.get(r.caseId) as number));
  const at = mean(deltas) ?? 0;
  const next = numbers();
  const means = Array.from({ length: deltas.length ? RESAMPLES : 0 }, () => {
    let sum = 0;
    for (let i = 0; i < deltas.length; i++)
      sum += deltas[Math.floor(next() * deltas.length)] as number;
    return sum / deltas.length;
  }).sort((x, y) => x - y);
  const low = means[Math.floor(RESAMPLES * 0.025)] ?? 0;
  const high = means[Math.ceil(RESAMPLES * 0.975) - 1] ?? 0;
  return {
    mean: at,
    low,
    high,
    won: deltas.filter((d) => d > 0).length,
    lost: deltas.filter((d) => d < 0).length,
    cases: deltas.length,
    tied: deltas.length < LEAST_CASES || Math.abs(at) < LEAST_DIFFERENCE || (low <= 0 && high >= 0),
  };
}

/** Every model of one workload in a run, in the order of `keys`. */
export function standings(rows: Scored[], keys: string[], basis: Basis): Standing[] {
  const of = new Map(keys.map((key) => [key, rows.filter((r) => r.modelKey === key)]));
  // Only the cases every model has settled: a model must not gain by which of its cases the
  // judge missed.
  const open = new Set(rows.filter((r) => measured(r) && !settled(r)).map((r) => r.caseId));
  return keys.map((modelKey) => {
    const own = of.get(modelKey) ?? [];
    const counted = own.filter(measured);
    const common = counted.filter((r) => !open.has(r.caseId));
    const answered = own.filter((r) => r.status === "ok").map((r) => r.latencyMs);
    const others = keys.filter((key) => key !== modelKey);
    return {
      modelKey,
      cases: own.length,
      failed: own.filter((r) => r.status === "failed").length,
      unavailable: own.length - counted.length,
      score: mean(counted.map((r) => caseValue(r, basis))),
      checks: basis === "plain" ? null : mean(counted.map((r) => caseValue(r, "checks"))),
      settled: counted.filter(settled).length,
      judged:
        basis === "plain" || !common.some((r) => r.judged)
          ? null
          : mean(common.map((r) => caseValue(r, "judged"))),
      judgedCases: common.length,
      cost: own.reduce((sum, r) => sum + r.costMicroEur, 0),
      meanMs: mean(answered),
      medianMs: median(answered),
      best:
        others.length > 0 &&
        others.every((key) => {
          const d = difference(own, of.get(key) ?? [], basis);
          return !d.tied && d.mean > 0;
        }),
    };
  });
}

const percent = (share: number) => `${Math.round(share * 100)}%`;

/** One comparison in words, for the page and for the record of a new default. */
export function inWords(d: Difference, cost?: { a: number; b: number }): string {
  const price =
    cost && cost.a > 0 && cost.b > 0 && Math.abs(cost.a - cost.b) / cost.b >= 0.05
      ? cost.a < cost.b
        ? `${percent(1 - cost.a / cost.b)} cheaper`
        : cost.a / cost.b < 2
          ? `${percent(cost.a / cost.b - 1)} dearer`
          : `${(cost.a / cost.b).toFixed(1)} times the cost`
      : null;
  if (d.tied) return `tied: these ${d.cases} cases show no difference${price ? `; ${price}` : ""}`;
  const half = (d.high - d.low) / 2;
  const [side, count] = d.mean > 0 ? ["better", d.won] : ["worse", d.lost];
  return `${side} on ${count} of ${d.cases} cases, by ${Math.abs(d.mean).toFixed(3)} ± ${half.toFixed(3)}${price ? `; ${price}` : ""}`;
}

/** A judge that misses more than a third of the planted faults is not relied on (#1050). */
export const TRUSTED_SHARE = 2 / 3;

/** What a judge caught of the faults planted for one workload. */
export interface JudgeCheck {
  planted: number;
  caught: number;
  /** The ids of the pairs whose fault it did not mark lower. */
  missed: string[];
}

export const trusted = (check: JudgeCheck | null | undefined): boolean =>
  !!check && check.planted > 0 && check.caught / check.planted >= TRUSTED_SHARE;

/** One workload of a run, ready to be shown. */
export interface Compared {
  basis: Basis;
  rows: Scored[];
  standings: Standing[];
  /** Whether a judge was asked to mark this workload. */
  asked: boolean;
  check: JudgeCheck | null;
}

export function compared(
  rows: Scored[],
  keys: string[],
  judge: { asked: boolean; check: JudgeCheck | null },
): Compared {
  const basis = basisOf(rows, { asked: judge.asked, trusted: trusted(judge.check) });
  return { basis, rows, standings: standings(rows, keys, basis), ...judge };
}

/** One model of a workload against another, in words. */
export function against(c: Compared, key: string, other: string): string | null {
  if (key === other) return null;
  const rows = (k: string) => c.rows.filter((r) => r.modelKey === k);
  const perCase = (k: string) => {
    const s = c.standings.find((x) => x.modelKey === k);
    return s?.cases ? s.cost / s.cases : 0;
  };
  const d = difference(rows(key), rows(other), c.basis);
  return d.cases ? inWords(d, { a: perCase(key), b: perCase(other) }) : null;
}

/** Why a judged run is compared on its checks alone, or null when it is not. */
export function judgeNote(c: Compared): string | null {
  if (!c.asked || c.basis !== "checks") return null;
  const measuredRows = c.rows.filter((r) => r.status !== "unavailable");
  const marked = measuredRows.filter((r) => r.judged).length;
  if (!marked) return "The judge gave no verdict, so the models are compared on the checks alone.";
  if (!c.check)
    return "This judge was not tried on planted faults, so the models are compared on the checks alone.";
  if (!trusted(c.check))
    return `The judge caught ${c.check.caught} of ${c.check.planted} planted faults, too few to rely on, so the models are compared on the checks alone.`;
  const open = measuredRows.filter((r) => !r.judged && r.status !== "failed").length;
  return `The judge gave no verdict on ${open} of ${measuredRows.length} answers, so the models are compared on the checks alone.`;
}

/** The least similarity a match should need, from a model's own results (#1053). */
export interface Cutoff {
  minSimilarity: number;
  /** Queries whose lowest right passage falls under it. */
  under: number;
  relevant: number;
  /** Queries where a passage that does not answer reaches it. */
  over: number;
  others: number;
}

/** The cut-off that keeps the right passages of 95% of the queries. */
export function cutoffOf(parts: Record<string, number>[]): Cutoff | null {
  const of = (name: string) => parts.flatMap((p) => (p[name] === undefined ? [] : [p[name]]));
  const relevant = of("similarity.relevant.min").sort((a, b) => a - b);
  const others = of("similarity.other.max");
  const at = relevant[Math.floor(relevant.length * 0.05)];
  if (at === undefined) return null;
  const minSimilarity = Math.max(-1, Math.floor(at * 100) / 100);
  return {
    minSimilarity,
    under: relevant.filter((s) => s < minSimilarity).length,
    relevant: relevant.length,
    over: others.filter((s) => s >= minSimilarity).length,
    others: others.length,
  };
}

/** How the app would use a decision model's answers to one kind of question (#1054). */
export interface KindShare {
  kind: string;
  asked: number;
  /** Answers the app would take as they are: at or over the threshold. */
  sure: number;
  /** The right ones among those. */
  right: number;
}

export function kindShares(parts: Record<string, number>[]): KindShare[] {
  const kinds = new Map<string, KindShare>();
  for (const part of parts)
    for (const [name, count] of Object.entries(part)) {
      const [figure, kind] = name.split(".") as [string, string | undefined];
      if (!kind || (figure !== "asked" && figure !== "sure" && figure !== "right")) continue;
      const row = kinds.get(kind) ?? { kind, asked: 0, sure: 0, right: 0 };
      row[figure] += count;
      kinds.set(kind, row);
    }
  return [...kinds.values()].sort((a, b) => a.kind.localeCompare(b.kind));
}
