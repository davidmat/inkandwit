/**
 * The services that are reached as model workloads (the integrations gateway, decision 844):
 *
 * - web search, the `websearch` workload: one search with the provider set on the admin's page,
 *   through AI Gateway's Web Search API. The one place that API is called;
 * - transcripts, the `transcribe` and `watch` workloads: a model listens to a recording or
 *   watches a video, for a transcript, a visual pass or a captured moment.
 *
 * They are model calls like any other: admitted and booked by the ledger, and sent through the
 * AI Gateway (decision 769). The gateway adds what a service has: the switch, state and figures.
 * `Models` reaches a model only through `serviceRunner`, which `modelsFor` wraps every runner
 * in, the tests' recorded ones too.
 */
import {
  BudgetRefused,
  NO_TEXT_KEPT,
  type Runner,
  type WebSearchWithHeaders,
  type Workload,
} from "@library/ai";
import type { Integration } from "@library/schema";
import { through } from "./gateway";

/** The service a workload belongs to, for the workloads that are one. */
export const SERVICE_OF: Partial<Record<Workload, Integration>> = {
  websearch: "websearch",
  transcribe: "transcripts",
  watch: "transcripts",
};

/**
 * A workload was asked for while its service is switched off. It is a `BudgetRefused`, so what
 * asked waits exactly as it does when fair use holds a call: a transcript stays queued, the
 * Librarian is told discovery waits. The words name no amount (decision 840).
 */
export class WorkloadOff extends BudgetRefused {
  constructor(workload: Workload) {
    super(workload, "essential");
    this.message = `${workload} calls wait for now (switched off)`;
  }
}

/**
 * A runner whose calls for a service's workloads go through the service's switch and are timed
 * and recorded. Every other workload is passed on as it is.
 */
export function serviceRunner(env: Pick<Env, "DB">, runner: Runner): Runner {
  return (model, body, workload, route) => {
    const service = SERVICE_OF[workload];
    if (!service) return runner(model, body, workload, route);
    return through(env.DB, service, () => runner(model, body, workload, route), {
      off: () => new WorkloadOff(workload),
    });
  };
}

/**
 * One web search through AI Gateway's Web Search API. Gateway credits pay for it, unless the
 * gateway stores a key of the provider's under the alias `default`: the default provider, Ceramic,
 * has none, and Exa has one (decision 972). Like a model call it tells
 * the gateway to keep no text, since a query is written from a member's Topics. The gateway's logs
 * are off as well, because it was seen not to follow that for a search paid with a provider's own
 * key (#418, decisions 1033 and 973).
 */
export async function searchWeb(
  env: Pick<Env, "AI" | "AI_GATEWAY_ID">,
  provider: string,
  body: unknown,
): Promise<unknown> {
  const { query, limit } = body as { query: string; limit?: number };
  const response = await (env.AI as WebSearchWithHeaders).websearch(
    { gatewayId: env.AI_GATEWAY_ID, provider, query, ...(limit ? { limit } : {}) },
    { extraHeaders: { ...NO_TEXT_KEPT } },
  );
  if (!response.ok)
    // The status goes with the error: the gateway names the failure's kind from it, never from
    // the provider's own words in the message, which can say anything.
    throw Object.assign(
      new Error(`web search failed (${response.status}): ${(await response.text()).slice(0, 300)}`),
      { status: response.status },
    );
  return response.json();
}
