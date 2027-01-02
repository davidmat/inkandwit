import prompts from "./prompts.json" with { type: "json" };
import type { Workload } from "./workloads.ts";

/**
 * A fingerprint of what the app asks a model for each workload today: its prompts, lengths and
 * format (#1052). The test bench works it out (`apps/bench/src/asked.ts`) and a test there fails
 * until `prompts.json` is written again after a change; a score with another one was measured on
 * an older prompt.
 */
export const PROMPTS: Record<Workload, string> = prompts;
