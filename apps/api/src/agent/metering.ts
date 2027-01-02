/**
 * The model every run of the Librarian and the Publicist uses, and what each of its calls costs:
 * booked to the member's ledger and added to the run's own total (decisions 125 and 322).
 */

import { tracing } from "cloudflare:workers";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Provider } from "@earendil-works/pi-ai/models";
import type { ModelRef } from "@earendil-works/pi-durable";
import { chatModel, costMicroEur, type Effort, type Priority, takesEffort } from "@library/ai";
import { effectiveConfig } from "../ai";
import { Ledger } from "../ledger";
import { agentHost, type RunKind } from "./host";

/** AI Gateway as the harness's provider, and a model of it by its gateway name. */
async function agentGateway(env: Env): Promise<{
  provider: Provider;
  model: (name: string) => { provider: string; id: string };
}> {
  const { createAI } = await import("agents/models/pi-ai");
  // The Librarian's calls hold the most of a library, and none may leave its text in the
  // gateway's log (criterion 15, decision 842). The adapter takes no header for a session's
  // calls, only whether the gateway logs them at all: so it logs nothing of them. Their
  // figures are in the app's own ledger and run scores.
  const ai = createAI({
    binding: env.AI,
    id: env.AI_GATEWAY_ID,
    collectLog: false,
    // A fault that passes is tried once more before a run fails of it, and a provider that is
    // silent is given up (decision 1802). The timeout is for its first byte, not for the answer.
    retries: { maxAttempts: 2, retryDelayMs: 500, backoff: "constant" },
    requestTimeoutMs: 120_000,
  });
  return { provider: ai.provider, model: (name: string) => ai(name) };
}

/**
 * Whether the harness can run a model of this name: it throws for one that is not in the catalogue
 * it came with, and then every run would fail. Asks no model.
 */
export async function agentKnows(env: Env, name: string): Promise<boolean> {
  const { model } = await agentGateway(env);
  try {
    model(name);
    return true;
  } catch {
    return false;
  }
}

type Level = Effort | undefined;

/**
 * The model provider and the `agent` workload's model: AI Gateway through the `AI` binding,
 * naming the model the admin portal (or the Worker's configuration) sets for `agent`, read again
 * for every new session so a change applies to the next run (decision 179); or a test's
 * provider. The Agents SDK's pi-ai adapter is loaded only when it is used.
 */
export function agentModels(
  env: () => Env,
): () => Promise<{ provider: Provider; model: ModelRef; effort: (kind: RunKind) => Level }> {
  let gateway: ReturnType<typeof agentGateway> | null = null;
  return async () => {
    const { model: name, effort, chatEffort } = chatModel(await effectiveConfig(env()), "agent");
    // A Chat answer is waited for, so it has a level of its own (decision 1801). A model that
    // takes none is left as the harness has it: not thinking.
    const level = (kind: RunKind): Level =>
      takesEffort(name) ? ((kind === "chat" ? chatEffort : undefined) ?? effort) : undefined;
    const test = agentHost.provider;
    if (test)
      return {
        effort: level,
        provider: test.provider,
        model: { provider: test.model.provider, modelId: test.model.id },
      };
    gateway ??= agentGateway(env());
    const { provider, model: named } = await gateway;
    const model = named(name);
    return { provider, effort: level, model: { provider: model.provider, modelId: model.id } };
  };
}

/** Books one model call, and adds it to the run it was made for. */
export async function meter(
  host: { env(): Env; userId(): string; sql: SqlStorage },
  message: AssistantMessage,
  run: { id: string; kind: RunKind; priority: Priority } | null,
): Promise<void> {
  const env = host.env();
  const usage = {
    input: message.usage.input + message.usage.cacheRead + message.usage.cacheWrite,
    output: message.usage.output,
    // The harness caches every prompt: what was read from the cache costs a fraction of the
    // input price, and what was written to it a little more (decision 1590).
    cacheRead: message.usage.cacheRead,
    cacheWrite: message.usage.cacheWrite,
  };
  const config = await effectiveConfig(env);
  const cost = costMicroEur(config, "agent", usage);
  // Pi dates a message when its request begins.
  const call = { model: message.model, ms: Date.now() - message.timestamp, fallback: false };
  await new Ledger(env.DB, host.userId()).record(
    "agent",
    run?.priority ?? "standard",
    usage,
    cost,
    call,
  );
  // The run's own total, for its scores (decision 322), and a span for the trace.
  if (run)
    host.sql.exec(
      "UPDATE librarian_runs SET model_calls = model_calls + 1, input_units = input_units + ?, cache_read_units = cache_read_units + ?, cache_write_units = cache_write_units + ?, output_units = output_units + ?, cost_micro_eur = cost_micro_eur + ? WHERE id = ?",
      usage.input,
      usage.cacheRead,
      usage.cacheWrite,
      usage.output,
      cost,
      run.id,
    );
  // A call no run can be named for still counts in the ledger; say so, so cost per article is not
  // read too low without a trace of why.
  if (!run) console.warn("a model call could not be tied to a run", { cost });
  traced("librarian.model_call", {
    "library.unattributed": !run,
    "librarian.run_id": run?.id,
    "librarian.run_kind": run?.kind,
    "gen_ai.request.model": message.model,
    "gen_ai.usage.input_tokens": usage.input,
    "gen_ai.usage.cache_read.input_tokens": usage.cacheRead,
    "gen_ai.usage.cache_creation.input_tokens": usage.cacheWrite,
    "gen_ai.usage.output_tokens": usage.output,
    "gen_ai.response.finish_reasons": message.stopReason,
    "library.cost_micro_eur": cost,
  });
}

/** A span in the Worker's trace with these attributes (decision 322); nothing when not traced. */
export function traced(
  name: string,
  attributes: Record<string, string | number | boolean | undefined>,
) {
  try {
    tracing.enterSpan(name, (span) => {
      span.setAttributes(attributes);
    });
  } catch {
    // Tracing is not available (an older runtime): the scores are still in D1.
  }
}
