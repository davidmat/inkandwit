/**
 * Workload aliases (docs/architecture.md, "Models"). Application code names a workload; which
 * model serves it lives in configuration: the API Worker's `WORKLOADS` variable for the defaults,
 * and the admin page's settings over them (decision 179).
 */

export const WORKLOADS = [
  "decide",
  "repair",
  "summarise",
  "relate",
  "watch",
  "transcribe",
  "embed",
  "agent",
  "websearch",
  "describe",
  "recipe",
] as const;
export type Workload = (typeof WORKLOADS)[number];

/** The request shape a workload's model speaks. */
export type WorkloadKind = "decision" | "chat" | "embedding" | "video" | "speech" | "search";

export const WORKLOAD_KIND: Record<Workload, WorkloadKind> = {
  decide: "decision",
  repair: "chat",
  summarise: "chat",
  relate: "chat",
  watch: "video",
  transcribe: "speech",
  embed: "embedding",
  agent: "chat",
  websearch: "search",
  describe: "chat",
  recipe: "chat",
};

export function isWorkload(name: string): name is Workload {
  return (WORKLOADS as readonly string[]).includes(name);
}

/**
 * How much a call matters when the monthly budget runs low (decision 32): optional calls stop at
 * 80% of the budget, standard calls at 100%, and essential calls (enrichment every new save needs)
 * always run.
 */
export type Priority = "essential" | "standard" | "optional";
