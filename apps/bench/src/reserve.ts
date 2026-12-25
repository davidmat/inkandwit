/**
 * The highest a case can cost (decision 336): its input's tokens and the reply's token limit at the
 * candidate's price, the judge's call when the workload has one, and reading a paragraph aloud.
 * A run reserves this before the case starts, so it cannot spend past its budget or the month's.
 */
import {
  DESCRIBE_MAX_TOKENS,
  estimateTokens,
  GIST_TOKENS,
  RECIPE_MAX_TOKENS,
  REPAIR_MAX_TOKENS,
  THINKING_ROOM,
  type Usage,
  WHY_TOKENS,
  type WorkloadConfig,
  type WorkloadSetting,
} from "@library/ai";
import { candidateCost } from "./candidate";
import type { BenchWorkload, CaseOf, SharedOf } from "./cases";
import type { BenchConfig } from "./config";
import { JUDGED } from "./scoring";

/** Room for what the bench adds around a case (system prompts, rubric, JSON). */
const OVERHEAD = 2_000;
/** Upper bounds on media: a talk is at most 90 minutes, a recording at most 30. */
export const WATCH_MAX_SECONDS = 90 * 60;
/** Gemini at low media resolution: about 100 tokens a second of video with its sound. */
const VIDEO_TOKENS_PER_SECOND = 100;
const RECORDING_MAX_SECONDS = 30 * 60;
/** Reading aloud runs at about two words a second; one and a half is the slow end. */
const WORDS_PER_SECOND = 1.5;
const IMAGE_TOKENS = 1_600;
const MARGIN = 1.25;

/** Most tokens (or units) a candidate's call on this case may use. */
export function highestUsage<W extends BenchWorkload>(
  workload: W,
  c: CaseOf[W],
  shared: SharedOf[W],
  /** summarise: the run asks in two calls (decision 1000). */
  summaryInTwo = false,
): Usage {
  const text = estimateTokens(JSON.stringify(c));
  switch (workload) {
    case "summarise":
      // In two calls (decision 1000) the second is given the first's answer and the owner's
      // context, not the text.
      return summaryInTwo
        ? {
            input: text + 2 * OVERHEAD + GIST_TOKENS,
            output: GIST_TOKENS + WHY_TOKENS + 2 * THINKING_ROOM,
          }
        : { input: text + OVERHEAD, output: 1_200 + THINKING_ROOM };
    case "relate":
      // A concept page is one call of up to 1,500 tokens; a pair is two calls, the question (300)
      // and the explanation (550), each sending the pair (#280).
      return (c as CaseOf["relate"]).kind === "concept"
        ? { input: text + OVERHEAD, output: 1_500 + THINKING_ROOM }
        : { input: 2 * (text + OVERHEAD), output: 850 + 2 * THINKING_ROOM };
    case "repair":
      return { input: text + OVERHEAD, output: REPAIR_MAX_TOKENS + THINKING_ROOM };
    case "recipe":
      // The page itself stays here: the model is sent its outline.
      return {
        input: estimateTokens((c as CaseOf["recipe"]).outline) + OVERHEAD,
        output: RECIPE_MAX_TOKENS + THINKING_ROOM,
      };
    case "describe":
      return { input: text + OVERHEAD + IMAGE_TOKENS, output: DESCRIBE_MAX_TOKENS + THINKING_ROOM };
    case "agent":
      return {
        input:
          text + OVERHEAD + estimateTokens(JSON.stringify((shared as SharedOf["agent"]).shelf)),
        output: 800 + THINKING_ROOM,
      };
    case "decide":
      return { input: text + OVERHEAD, output: 0 };
    case "embed":
      return { input: text, output: 0 };
    case "websearch":
      return { input: 1, output: 0 };
    case "watch":
      return { input: WATCH_MAX_SECONDS * VIDEO_TOKENS_PER_SECOND, output: 60_000 + THINKING_ROOM };
    case "transcribe": {
      const t = c as CaseOf["transcribe"];
      if ("text" in t) {
        const words = t.text.split(/\s+/).length;
        return { input: Math.ceil(words / WORDS_PER_SECOND) + 30, output: 0 };
      }
      return { input: RECORDING_MAX_SECONDS, output: 0 };
    }
  }
  return { input: text + OVERHEAD, output: 4_000 };
}

/** The judge's call on one reply: the reference (cut at 24,000 characters) and the reply. */
export const JUDGE_USAGE: Usage = {
  input: (24_000 + 8_000) / 4 + 1_000,
  output: 400 + THINKING_ROOM,
};

/** Euros, in micro-euros, of a call priced in dollars per million. */
export function usdCost(
  price: { input: number; output: number },
  usage: Usage,
  eurPerUsd: number,
): number {
  return Math.round(
    ((usage.input * price.input + usage.output * price.output) / 1e6) * eurPerUsd * 1e6,
  );
}

/** What the bench reserves before one case, in micro-euros. */
export function highestCost<W extends BenchWorkload>(input: {
  workload: W;
  case: CaseOf[W];
  shared: SharedOf[W];
  base: WorkloadConfig;
  setting: WorkloadSetting;
  bench: BenchConfig;
  judged: boolean;
  summaryInTwo?: boolean | undefined;
}): number {
  const { workload, base } = input;
  let total = candidateCost(
    base,
    workload,
    input.setting,
    highestUsage(workload, input.case, input.shared, input.summaryInTwo),
  );
  if (input.judged && JUDGED.includes(workload))
    total += usdCost(input.bench.judge.price, JUDGE_USAGE, base.eurPerUsd);
  if (workload === "transcribe" && "text" in (input.case as CaseOf["transcribe"]))
    total += usdCost(
      { input: input.bench.voices.price, output: 0 },
      { input: (input.case as { text: string }).text.length, output: 0 },
      base.eurPerUsd,
    );
  return Math.ceil(total * MARGIN);
}

/** What embedding a dataset's documents once per model may cost. */
export function documentsCost(
  shared: SharedOf["embed"],
  base: WorkloadConfig,
  setting: WorkloadSetting,
): number {
  const input = shared.documents.reduce((n, d) => n + estimateTokens(d.text), 0);
  return Math.ceil(candidateCost(base, "embed", setting, { input, output: 0 }) * MARGIN);
}
