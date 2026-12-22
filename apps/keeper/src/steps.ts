import type { WorkflowStep } from "cloudflare:workers";

/** The part of a Workflow's steps used here; tests pass one that runs each step at once. */
export interface Steps {
  /** Does a part of the work once: a run that is taken up again gets the answer it gave. */
  do<T>(name: string, work: () => Promise<T>): Promise<T>;
}

/** A step is tried again three times: the database and the bucket have their bad minutes. */
export function workflowSteps(step: WorkflowStep): Steps {
  return {
    do: <T>(name: string, work: () => Promise<T>) =>
      step.do(
        name,
        {
          retries: { limit: 3, delay: "30 seconds", backoff: "exponential" },
          timeout: "15 minutes",
        },
        work as () => Promise<never>,
      ) as Promise<T>,
  };
}
