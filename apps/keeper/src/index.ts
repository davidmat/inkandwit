/**
 * The keeper (milestone 21, decision 1071; docs/backups.md): backs the library up every day, tests
 * the restore every week, and puts back what was lost. Both are Workflows: `BackupRun` starts by
 * the clock, and `RestoreRun` by the clock without parameters, which is the test, or from the
 * "Restore" workflow in GitHub Actions with what is asked for.
 */
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { type BackedUp, backUp } from "./backup";
import { type Outcome, type RestoreRequest, restore } from "./restore";
import { workflowSteps } from "./steps";

export class BackupRun extends WorkflowEntrypoint<Env> {
  async run(event: WorkflowEvent<unknown>, step: WorkflowStep): Promise<BackedUp> {
    return backUp(this.env, workflowSteps(step), event.instanceId);
  }
}

export class RestoreRun extends WorkflowEntrypoint<Env> {
  async run(event: WorkflowEvent<Partial<RestoreRequest>>, step: WorkflowStep): Promise<Outcome> {
    const asked = event.payload?.kind
      ? (event.payload as RestoreRequest)
      : { kind: "test" as const };
    return restore(this.env, workflowSteps(step), event.instanceId, asked);
  }
}

export default {
  // No address leads here; a Worker needs a handler all the same.
  fetch: () => new Response("Not found.", { status: 404 }),
} satisfies ExportedHandler<Env>;
