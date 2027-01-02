/**
 * A run is a Workflow instance (decision 333): one step per case and candidate, `parallel` at a
 * time, each writing its result to D1. Before each case the step holds the case's highest possible
 * cost against the run's budget and the month's; a case that does not fit is not started and the
 * run stops at its budget. A step looks for its own result first, so a retry never calls the model
 * twice for a written result. Stop from the page marks the run stopping; no further case starts.
 */
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import {
  BudgetRefused,
  CallTimedOut,
  Models,
  passing,
  type Runner,
  WorkloadConfig,
} from "@library/ai";
import type { BenchApi } from "@library/schema";
import { candidateConfig, Meter } from "./candidate";
import type { BenchWorkload, CaseOf, Dataset, SharedOf } from "./cases";
import type { JudgeCheck } from "./compare";
import { type BenchConfig, benchConfig, eurToMicro, monthOf } from "./config";
import { loadDataset, loadPlanted } from "./datasets";
import { askJudge, executeCase, judgeModels } from "./execute";
import type { JudgedWorkload, PlantedSet } from "./judge";
import { benchMedia } from "./media";
import { benchOf, type Candidate, type Plan } from "./plan";
import { documentsCost, highestCost, judgeCheckCost } from "./reserve";
import { benchRunner } from "./runner";
import { embedDocuments, JUDGED, reason } from "./scoring";
import { planRun, type RunRequest, RunRequestInput } from "./start";
import {
  createRun,
  finishRun,
  getRun,
  hasResult,
  JudgeChecks,
  markRunning,
  monthSpend,
  reserve,
  saveJudgeCheck,
  settle,
} from "./store";

const BUDGET_NOTE = "Stopped at its budget: the next case could not be reserved.";

export type StepOutcome = "ok" | "budget" | "stopped";

/** What a run needs from its environment; tests pass stand-ins. */
export interface RunContext {
  db: D1Database;
  media: R2Bucket;
  ai: Ai;
  bench: BenchConfig;
  dataset: <W extends BenchWorkload>(workload: W) => Promise<Dataset<W>>;
  planted: () => Promise<PlantedSet>;
  runner: (role: "candidate" | "judge") => Runner;
  library: () => BenchApi;
  now: () => number;
}

/** The part of `WorkflowStep` a run uses. */
export interface Steps {
  do<T>(name: string, config: StepConfig, callback: () => Promise<T>): Promise<T>;
}
type StepConfig = Parameters<WorkflowStep["do"]>[1];

/** A case step is retried twice when the Worker itself fails; model failures are results. */
export const CASE_STEP: StepConfig = {
  retries: { limit: 2, delay: "10 seconds", backoff: "exponential" },
  timeout: "15 minutes",
};

const vectorsKey = (runId: string, key: string) =>
  `runs/${runId}/embed/${encodeURIComponent(key)}.json`;

/** A run started from GitHub Actions brings its request; the start step plans it (decision 337). */
export interface RunParams {
  runId: string;
  request?: RunRequest;
}

async function createFromRequest(
  ctx: RunContext,
  runId: string,
  request: RunRequest,
): Promise<string | null> {
  if (await getRun(ctx.db, runId)) return null;
  const parsed = RunRequestInput.safeParse(request);
  if (!parsed.success)
    return `the request is not a run: ${parsed.error.issues.map((i) => `${i.path.join(".") || "request"} ${i.message}`).join("; ")}`;
  request = parsed.data;
  const { config, catalogue } = await ctx.library().configuration();
  const { spent, held } = await monthSpend(ctx.db, monthOf(ctx.now()));
  const { plan, casesTotal, errors } = await planRun({
    request,
    base: WorkloadConfig.parse(config),
    catalogue,
    bench: ctx.bench,
    dataset: ctx.dataset,
    planted: ctx.planted,
    monthLeft: Math.max(0, eurToMicro(ctx.bench.budget.monthEur) - spent - held),
  });
  if (errors.length) return errors.join(" ");
  await createRun(ctx.db, {
    id: runId,
    userId: "github-actions",
    plan,
    budget: eurToMicro(request.budgetEur),
    casesTotal,
    at: ctx.now(),
  });
  return null;
}

export async function runBench(
  ctx: RunContext,
  runId: string,
  step: Steps,
  request?: RunRequest,
): Promise<void> {
  if (request) {
    const refused = await step.do("plan", CASE_STEP, () => createFromRequest(ctx, runId, request));
    if (refused) throw new NonRetryableError(`The run was not started: ${refused}`);
  }
  const started = await step.do("start", CASE_STEP, async () => {
    const status = await markRunning(ctx.db, runId);
    return status ?? "missing";
  });
  if (started === "missing") return;
  if (started !== "running") {
    await step.do("end", CASE_STEP, () => finishRun(ctx.db, runId, "stopped", ctx.now()));
    return;
  }
  const run = await getRun(ctx.db, runId);
  if (!run) return;
  const plan = run.plan;
  const end = async (
    status: "done" | "budget" | "stopped" | "failed",
    note: string | null = null,
  ) => {
    await step.do("end", CASE_STEP, () => finishRun(ctx.db, runId, status, ctx.now(), note));
  };

  for (const [workload, candidates] of Object.entries(plan.workloads) as [
    BenchWorkload,
    Candidate[],
  ][]) {
    const dataset = await ctx.dataset(workload);
    if (dataset.version !== plan.datasets[workload]?.version) {
      await end(
        "failed",
        `The ${workload} dataset changed after the run started; start a new run.`,
      );
      return;
    }
    if (workload === "embed")
      for (const candidate of candidates) {
        const outcome = await step.do(`embed documents · ${candidate.key}`, CASE_STEP, () =>
          embedAll(ctx, runId, plan, candidate, dataset as Dataset<"embed">),
        );
        if (outcome !== "ok") {
          await end(
            outcome === "budget" ? "budget" : "stopped",
            outcome === "budget" ? BUDGET_NOTE : null,
          );
          return;
        }
      }
    if (plan.judged && JUDGED.includes(workload)) {
      const outcome = await step.do(`check the judge · ${workload}`, CASE_STEP, () =>
        checkJudge(ctx, runId, plan, workload as JudgedWorkload),
      );
      if (outcome !== "ok") {
        await end(outcome, outcome === "budget" ? BUDGET_NOTE : null);
        return;
      }
    }
    // In rotation: each case on every model before the next case, so models advance together.
    const pairs = dataset.cases.flatMap((c) => candidates.map((candidate) => ({ c, candidate })));
    for (let i = 0; i < pairs.length; i += ctx.bench.parallel) {
      const outcomes = await Promise.all(
        pairs
          .slice(i, i + ctx.bench.parallel)
          .map(({ c, candidate }) =>
            step.do(`${workload} · ${candidate.key} · ${caseId(c)}`, CASE_STEP, () =>
              runCase(ctx, runId, plan, workload, candidate, c, dataset.shared),
            ),
          ),
      );
      if (outcomes.includes("stopped")) {
        await end("stopped");
        return;
      }
      if (outcomes.includes("budget")) {
        await end("budget", BUDGET_NOTE);
        return;
      }
    }
  }
  await end("done");
}

export const caseId = (c: unknown): string => (c as { id: string }).id;

/**
 * Asks the run's judge about the faults planted for this workload, once for each version of its
 * rubric and pairs (#1050): each pair is the same answer twice, one with a fault, and the judge
 * caught it when it marked that one lower. Nothing is written when its provider does not answer:
 * the run goes on, compared on its checks, and the next run asks again.
 */
async function checkJudge(
  ctx: RunContext,
  runId: string,
  plan: Plan,
  workload: JudgedWorkload,
): Promise<StepOutcome> {
  const set = await ctx.planted();
  const model = plan.judgeModel;
  // A deploy between the plan and this step changed the judge's setting: nothing to hold it to.
  if (!model || set.version !== plan.judgeVersion) return "ok";
  if ((await JudgeChecks.read(ctx.db)).of(plan, workload)) return "ok";
  const pairs = set.pairs.filter((p) => p.workload === workload);
  const bench = benchOf(ctx.bench, plan);
  const at = ctx.now();
  const month = monthOf(at);
  const holdId = `${runId}/${workload}/judge`;
  const held = await reserve(ctx.db, {
    id: holdId,
    runId,
    month,
    amount: judgeCheckCost(pairs, bench.judge.price, plan.base.eurPerUsd),
    monthBudget: Math.round(ctx.bench.budget.monthEur * 1e6),
    at,
  });
  if (!held) return (await getRun(ctx.db, runId))?.status === "stopping" ? "stopped" : "budget";
  const meter = new Meter();
  const judge = judgeModels(plan.base, bench, ctx.runner("judge"), meter);
  const caught = await Promise.all(
    pairs.map(async (pair) => {
      try {
        const [fair, faulty] = await Promise.all(
          [pair.fair, pair.faulty].map((reply) => askJudge(judge, workload, pair.reference, reply)),
        );
        return (faulty?.score ?? 1) < (fair?.score ?? 0);
      } catch (error) {
        // An answer that cannot be read twice is a fault of the judge's; an outage is not.
        return passing(error) || error instanceof CallTimedOut || error instanceof BudgetRefused
          ? null
          : false;
      }
    }),
  );
  await settle(ctx.db, holdId, month, null, meter.costMicroEur, runId, ctx.now());
  if (!caught.includes(null)) {
    const check: JudgeCheck = {
      planted: pairs.length,
      caught: caught.filter(Boolean).length,
      missed: pairs.filter((_, i) => !caught[i]).map((p) => p.id),
    };
    await saveJudgeCheck(
      ctx.db,
      { model, version: set.version, workload },
      check,
      runId,
      ctx.now(),
    );
  }
  return "ok";
}

/** Embeds the dataset's documents once per model and keeps the vectors in R2. */
async function embedAll(
  ctx: RunContext,
  runId: string,
  plan: Plan,
  candidate: Candidate,
  dataset: Dataset<"embed">,
): Promise<StepOutcome> {
  const key = vectorsKey(runId, candidate.key);
  if (await ctx.media.head(key)) return "ok";
  const at = ctx.now();
  const month = monthOf(at);
  const holdId = `${runId}/embed/${candidate.key}/documents`;
  const held = await reserve(ctx.db, {
    id: holdId,
    runId,
    month,
    amount: documentsCost(dataset.shared, plan.base, candidate.setting),
    monthBudget: Math.round(ctx.bench.budget.monthEur * 1e6),
    at,
  });
  if (!held) return (await getRun(ctx.db, runId))?.status === "stopping" ? "stopped" : "budget";
  const meter = new Meter();
  let vectors: number[][] | null = null;
  let away = false;
  try {
    const models = new Models(
      candidateConfig(plan.base, "embed", candidate.setting),
      ctx.runner("candidate"),
      meter,
    );
    vectors = await embedDocuments(models, dataset.shared.documents);
  } catch (error) {
    // Each query then fails; the model is not retried here. Where the provider did not answer,
    // `null` is kept in the vectors' place, and the queries are unavailable instead.
    if (passing(error) || error instanceof CallTimedOut) away = true;
    console.warn(`embedding documents with ${candidate.key} failed: ${reason(error)}`);
  }
  if (vectors || away) await ctx.media.put(key, JSON.stringify(vectors));
  await settle(ctx.db, holdId, month, null, meter.costMicroEur, runId, ctx.now());
  return "ok";
}

/** One case for one candidate: hold, run, score, write, settle. */
export async function runCase<W extends BenchWorkload>(
  ctx: RunContext,
  runId: string,
  plan: Plan,
  workload: W,
  candidate: Candidate,
  c: CaseOf[W],
  shared: SharedOf[W],
): Promise<StepOutcome> {
  const id = caseId(c);
  const where = { runId, workload, modelKey: candidate.key, caseId: id };
  if (await hasResult(ctx.db, where)) return "ok";
  const run = await getRun(ctx.db, runId);
  if (!run || run.status === "stopping") return "stopped";
  const at = ctx.now();
  const month = monthOf(at);
  const holdId = `${runId}/${workload}/${candidate.key}/${id}`;
  const held = await reserve(ctx.db, {
    id: holdId,
    runId,
    month,
    amount: highestCost({
      workload,
      case: c,
      shared,
      base: plan.base,
      setting: candidate.setting,
      bench: benchOf(ctx.bench, plan),
      judged: plan.judged,
    }),
    monthBudget: Math.round(ctx.bench.budget.monthEur * 1e6),
    at,
  });
  if (!held) return (await getRun(ctx.db, runId))?.status === "stopping" ? "stopped" : "budget";

  let documentVectors: number[][] | null | undefined;
  if (workload === "embed") {
    const kept = await ctx.media.get(vectorsKey(runId, candidate.key));
    if (kept) documentVectors = JSON.parse(await kept.text()) as number[][] | null;
  }
  let executed: Awaited<ReturnType<typeof executeCase>>;
  try {
    executed = await executeCase({
      workload,
      case: c,
      shared,
      candidate,
      base: plan.base,
      bench: benchOf(ctx.bench, plan),
      judged: plan.judged,
      candidateRunner: ctx.runner("candidate"),
      judgeRunner: ctx.runner("judge"),
      media: (spent) =>
        benchMedia({ AI: ctx.ai, MEDIA: ctx.media }, ctx.bench, plan.base.eurPerUsd, spent),
      ...(documentVectors === undefined ? {} : { documentVectors }),
    });
  } catch (error) {
    // Scorers turn model failures into results; anything else is the bench's own fault. (The
    // bench's Meter admits every call, so no BudgetRefused reaches here: the hold is the budget.)
    executed = {
      outcome: {
        status: "failed",
        score: 0,
        parts: {},
        output: "",
        note: `bench error: ${reason(error)}`,
        verdict: null,
      },
      usage: { input: 0, output: 0 },
      cost: 0,
      bench: 0,
      latency: 0,
    };
  }
  await settle(
    ctx.db,
    holdId,
    month,
    {
      runId,
      workload,
      modelKey: candidate.key,
      caseId: id,
      outcome: executed.outcome,
      usage: executed.usage,
      costMicroEur: executed.cost,
      benchMicroEur: executed.bench,
      latencyMs: executed.latency,
    },
    executed.cost + executed.bench,
    runId,
    ctx.now(),
  );
  return "ok";
}

export function runContext(env: Env): RunContext {
  return {
    db: env.DB,
    media: env.MEDIA,
    ai: env.AI,
    bench: benchConfig(env),
    dataset: (workload) => loadDataset(env, workload),
    planted: () => loadPlanted(env),
    runner: () => {
      throw new Error("set per run");
    },
    library: () => env.LIBRARY as unknown as BenchApi,
    now: () => Date.now(),
  };
}

export class BenchRun extends WorkflowEntrypoint<Env, RunParams> {
  async run(event: WorkflowEvent<RunParams>, step: WorkflowStep): Promise<void> {
    const { runId, request } = event.payload;
    const ctx: RunContext = {
      ...runContext(this.env),
      runner: (role) => benchRunner(this.env, runId, role),
    };
    await runBench(ctx, runId, step as unknown as Steps, request);
  }
}
