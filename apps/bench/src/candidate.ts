/**
 * A candidate: one model tried on one workload. The bench asks it through `Models` from
 * `packages/ai`, with the app's configuration in use and only this workload's setting replaced, so
 * the request is shaped exactly as production shapes it (decision 331).
 */
import {
  applySettings,
  costMicroEur,
  type Gate,
  Models,
  type Priority,
  type Runner,
  type Usage,
  WORKLOAD_KIND,
  type Workload,
  type WorkloadConfig,
  WorkloadSetting,
} from "@library/ai";

/** The app's configuration with one workload's model replaced by the candidate's. */
export function candidateConfig(
  base: WorkloadConfig,
  workload: Workload,
  setting: WorkloadSetting,
): WorkloadConfig {
  if (setting.kind !== WORKLOAD_KIND[workload])
    throw new Error(`${workload} needs a ${WORKLOAD_KIND[workload]} model, not ${setting.kind}`);
  const config = applySettings(base, { [workload]: setting });
  // A candidate is tried alone: no fallback model may answer for it.
  if (setting.kind === "chat") {
    const chat = config[workload as "summarise"];
    if (chat)
      config[workload as "summarise"] = {
        model: chat.model,
        ...(chat.effort ? { effort: chat.effort } : {}),
      };
  }
  return config;
}

/**
 * Counts what a case's calls used and cost. The bench's budget is reserved and settled by the run
 * (run.ts), so every call is admitted here.
 */
export class Meter implements Gate {
  calls = 0;
  usage: Usage = { input: 0, output: 0 };
  costMicroEur = 0;

  async admit(_workload: Workload, _priority: Priority): Promise<boolean> {
    return true;
  }

  async record(
    _workload: Workload,
    _priority: Priority,
    usage: Usage,
    cost: number,
  ): Promise<void> {
    this.calls += 1;
    this.usage = {
      input: this.usage.input + usage.input,
      output: this.usage.output + usage.output,
    };
    this.costMicroEur += cost;
  }
}

/** A runner that also adds up the time its calls take, in milliseconds. */
export function timed(runner: Runner): { runner: Runner; elapsed: () => number } {
  let total = 0;
  return {
    runner: async (model, body, workload, route) => {
      const start = Date.now();
      try {
        return await runner(model, body, workload, route);
      } finally {
        total += Date.now() - start;
      }
    },
    elapsed: () => total,
  };
}

/** `Models` for a candidate, metered by `meter`. */
export function candidateModels(
  base: WorkloadConfig,
  workload: Workload,
  setting: WorkloadSetting,
  runner: Runner,
  meter: Meter,
): Models {
  return new Models(candidateConfig(base, workload, setting), runner, meter);
}

/** Cost in micro-euros of the given usage at the candidate's price. */
export function candidateCost(
  base: WorkloadConfig,
  workload: Workload,
  setting: WorkloadSetting,
  usage: Usage,
): number {
  return costMicroEur(candidateConfig(base, workload, setting), workload, usage);
}

export { WorkloadSetting };
