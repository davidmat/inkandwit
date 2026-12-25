/**
 * Runs one case for one candidate and scores it: the candidate's calls go through `Models` with
 * only its workload's setting replaced, metered and timed; the judge, when the workload has one,
 * is a separate `Models` with the judge's model (decision 335).
 */
import { Models, type Runner, type WorkloadConfig } from "@library/ai";
import { candidateModels, Meter, timed } from "./candidate";
import type { BenchWorkload, CaseOf, SharedOf } from "./cases";
import type { BenchConfig } from "./config";
import { judgeMessages, parseVerdict } from "./judge";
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

export async function executeCase<W extends BenchWorkload>(input: {
  workload: W;
  case: CaseOf[W];
  shared: SharedOf[W];
  candidate: Candidate;
  base: WorkloadConfig;
  bench: BenchConfig;
  judged: boolean;
  summaryInTwo?: boolean;
  candidateRunner: Runner;
  judgeRunner: Runner;
  media: (spent: (microEur: number) => void) => Media;
  documentVectors?: number[][];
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
        ? async (workload, reference, reply) =>
            parseVerdict(
              workload,
              await judgeWith.chat(
                "summarise",
                judgeMessages(workload, reference, reply),
                "standard",
                {
                  maxTokens: 400,
                  whole: true,
                },
              ),
            )
        : null,
    media: input.media((spent) => {
      voice += spent;
    }),
    ...(input.documentVectors ? { documentVectors: input.documentVectors } : {}),
    ...(input.summaryInTwo ? { summaryInTwo: true } : {}),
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
