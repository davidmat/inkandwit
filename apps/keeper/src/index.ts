/**
 * The keeper (milestone 21, decision 1071; docs/backups.md): backs the library up every day, tests
 * the restore every week, and puts back what was lost. Both are Workflows: `BackupRun` starts by
 * the clock, and `RestoreRun` by the clock without parameters, which is the test, or from the
 * "Back up or restore" workflow in GitHub Actions with what is asked for.
 *
 * It also counts the errors of the other Workers (`faults.ts`) and says whether all is well
 * (`health.ts`, decision 1079): at its address in fixed words, and to the portal in full through
 * `KeeperService`, which only the API Worker's binding reaches.
 */
import {
  WorkerEntrypoint,
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import type { KeeperApi, KeeperHealth } from "@library/schema";
import { cleanLogs } from "@library/schema/logs";
import { type BackedUp, backUp } from "./backup";
import { countFaults, faultsIn, forgetFaults } from "./faults";
import { health, troubles } from "./health";
import { type Outcome, type RestoreRequest, restore } from "./restore";
import { workflowSteps } from "./steps";

// No line of the log names a page or quotes a text (decision 1271).
cleanLogs();

export class BackupRun extends WorkflowEntrypoint<Env> {
  async run(event: WorkflowEvent<unknown>, step: WorkflowStep): Promise<BackedUp> {
    try {
      return await backUp(this.env, workflowSteps(step), event.instanceId);
    } finally {
      // Whatever became of the backup, and never a reason for it to fail.
      await step
        .do("forget old errors", () => forgetFaults(this.env.KEEPER, Date.now()))
        .catch((error) => console.error("old errors are still kept", error));
    }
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

/** For the admin portal, through the API Worker, which checks the admin's session. */
export class KeeperService extends WorkerEntrypoint<Env> implements KeeperApi {
  health(): Promise<KeeperHealth> {
    return health(this.env, Date.now());
  }
}

const HEADERS = {
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex",
  "Strict-Transport-Security": "max-age=31536000",
};

/** The answer to `/status` is worked out once a minute at most: anybody can ask for it. */
let known: { at: number; answer: Promise<string> } | null = null;
const KNOWN_MS = 60_000;

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const json = (body: string) =>
      new Response(body, {
        headers: { ...HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    if (request.method !== "GET" && request.method !== "HEAD")
      return new Response("Not found.", { status: 404, headers: HEADERS });
    if (pathname === "/health")
      return json(
        JSON.stringify({
          status: "ok",
          service: "keeper",
          environment: env.ENVIRONMENT,
          commit: env.COMMIT,
        }),
      );
    if (pathname === "/status") {
      const now = Date.now();
      if (!known || known.at < now - KNOWN_MS)
        known = {
          at: now,
          answer: troubles(env, now).then((found) => JSON.stringify({ troubles: found })),
        };
      try {
        return json(await known.answer);
      } catch {
        known = null;
        return new Response("The keeper cannot tell.", { status: 503, headers: HEADERS });
      }
    }
    return new Response("Not found.", { status: 404, headers: HEADERS });
  },

  async tail(items, env) {
    await countFaults(env.KEEPER, faultsIn(items, Date.now()));
  },
} satisfies ExportedHandler<Env>;
