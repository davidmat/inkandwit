import type { Workload } from "./workloads.ts";

/**
 * How long one call of a workload may take (decision 1515). A queue's batch is handled one message
 * after another, so a call that never answers holds other members' saves. Each is well over what a
 * slow answer takes, and a model and its fallback together stay inside a stage's lease.
 */
export const CALL_DEADLINE_MS: Record<Workload, number> = {
  decide: 60_000,
  embed: 60_000,
  websearch: 30_000,
  summarise: 3 * 60_000,
  relate: 3 * 60_000,
  describe: 3 * 60_000,
  recipe: 3 * 60_000,
  repair: 5 * 60_000,
  agent: 5 * 60_000,
  transcribe: 5 * 60_000,
  watch: 8 * 60_000,
};

/** A call outlasted its deadline. Its words say "timed out", which is how its kind is told. */
export class CallTimedOut extends Error {
  constructor(what: string) {
    super(`${what} timed out`);
    this.name = "CallTimedOut";
  }
}

/**
 * Ends a call at its deadline, whether or not it heeds the signal: a binding may ignore it, and
 * the one who waits must go on all the same.
 */
export async function withDeadline<T>(
  what: string,
  ms: number,
  call: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new CallTimedOut(what);
      reject(error);
      controller.abort(error);
    }, ms);
  });
  const answer = call(controller.signal);
  // One that fails after its deadline has nobody left to tell.
  answer.catch(() => {});
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}
