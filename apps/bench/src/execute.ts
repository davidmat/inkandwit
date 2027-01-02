/**
 * Runs one case for one candidate and scores it: the candidate's calls go through `Models` with
 * only its workload's setting replaced, metered and timed; the judge, when the workload has one,
 * is a separate `Models` with the judge's model (decision 335).
 */
import {
  BudgetRefused,
  CallTimedOut,
  Models,
  passing,
  type Runner,
  type WorkloadConfig,
} from "@library/ai";
import { candidateModels, Meter, timed } from "./candidate";
import type { BenchWorkload, CaseOf, SharedOf } from "./cases";
import type { BenchConfig } from "./config";
import { type JudgedWorkload, judgeMessages, parseVerdict, type Verdict } from "./judge";
import type { Candidate } from "./plan";
import { JUDGED, type Media, type Outcome, type ScoreContext, scoreCase } from "./scoring";

export interface Executed {
  outcome: Outcome;
  usage: { input: number; output: number };
  /** The candidate's calls, in micro-euros. */
  cost: number;
  /** The bench's own calls for the case (judge, voice), in micro-euros. */
  bench: number;
  latency: number;
}

/** The judge as a chat model, metered at the judge's price. */
export function judgeModels(
  base: WorkloadConfig,
  bench: BenchConfig,
  runner: Runner,
  meter: Meter,
): Models {
  return new Models(
    {
      ...base,
      summarise: { model: bench.judge.model },
      prices: { ...base.prices, summarise: bench.judge.price },
    },
    runner,
    meter,
  );
}

/** Tokens a verdict may take. */
export const VERDICT_TOKENS = 400;
/** Most answers of a judge that are paid for one verdict: one that cannot be read is asked again. */
export const VERDICT_TRIES = 2;

/**
 * Asks the judge for a verdict. It is not the model under test, so an outage gets two more tries
 * here (each of which `Models` tries twice itself) and an answer that cannot be read one.
 */
export async function askJudge(
  judge: Models,
  workload: JudgedWorkload,
  reference: string,
  reply: string,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<Verdict> {
  for (let away = 0, unread = 0; ; ) {
    try {
      const text = await judge.chat(
        "summarise",
        judgeMessages(workload, reference, reply),
        "standard",
        { maxTokens: VERDICT_TOKENS, whole: true },
      );
      return parseVerdict(workload, text);
    } catch (error) {
      if (error instanceof BudgetRefused) throw error;
      if (passing(error) || error instanceof CallTimedOut) {
        if (++away > 2) throw error;
        await wait(JUDGE_WAIT_MS * away);
      } else if (++unread >= VERDICT_TRIES) throw error;
    }
  }
}
const JUDGE_WAIT_MS = 2_000;

export async function executeCase<W extends BenchWorkload>(input: {
  workload: W;
  case: CaseOf[W];
  shared: SharedOf[W];
  candidate: Candidate;
  base: WorkloadConfig;
  bench: BenchConfig;
  judged: boolean;
  candidateRunner: Runner;
  judgeRunner: Runner;
  media: (spent: (microEur: number) => void) => Media;
  documentVectors?: number[][] | null;
}): Promise<Executed> {
  const meter = new Meter();
  const clock = timed(input.candidateRunner);
  const models = candidateModels(
    input.base,
    input.workload,
    input.candidate.setting,
    clock.runner,
    meter,
  );
  const judgeMeter = new Meter();
  let voice = 0;
  const judgeWith = judgeModels(input.base, input.bench, input.judgeRunner, judgeMeter);
  const ctx: ScoreContext<W> = {
    models,
    shared: input.shared,
    judge:
      input.judged && JUDGED.includes(input.workload)
        ? (workload, reference, reply) => askJudge(judgeWith, workload, reference, reply)
        : null,
    media: input.media((spent) => {
      voice += spent;
    }),
    ...(input.documentVectors === undefined ? {} : { documentVectors: input.documentVectors }),
    ...(input.candidate.cascade ? { cascade: true } : {}),
  };
  // A scorer that throws still spent what its calls cost: that is settled, not zero (#280).
  let outcome: Awaited<ReturnType<typeof scoreCase>>;
  try {
    outcome = await scoreCase(input.workload, input.case, ctx);
  } catch (error) {
    outcome = {
      status: "failed",
      score: 0,
      parts: {},
      output: "",
      note: `bench error: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500),
      verdict: null,
    };
  }
  return {
    outcome,
    usage: meter.usage,
    cost: meter.costMicroEur,
    bench: judgeMeter.costMicroEur + voice,
    latency: clock.elapsed(),
  };
}
