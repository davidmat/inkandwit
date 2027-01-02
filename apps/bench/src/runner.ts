/**
 * Calls models through the AI Gateway, as the API Worker's `gatewayRunner` does, with the run
 * named in the gateway's log metadata so bench calls can be told from the app's. As there, no
 * call leaves its text in the gateway's log.
 */
import {
  bindingBody,
  NO_TEXT_KEPT,
  type Runner,
  replyOf,
  type WebSearchWithHeaders,
} from "@library/ai";

export function benchRunner(
  env: Pick<Env, "AI" | "AI_GATEWAY_ID">,
  runId: string,
  role: "candidate" | "judge",
): Runner {
  return async (model, body, workload, route) => {
    if (workload === "websearch") {
      const { query, limit } = body as { query: string; limit?: number };
      const response = await (env.AI as WebSearchWithHeaders).websearch(
        { gatewayId: env.AI_GATEWAY_ID, provider: model, query, ...(limit ? { limit } : {}) },
        { extraHeaders: { ...NO_TEXT_KEPT } },
      );
      if (!response.ok)
        throw Object.assign(
          new Error(
            `web search failed (${response.status}): ${(await response.text()).slice(0, 300)}`,
          ),
          { status: response.status },
        );
      return response.json();
    }
    const sent = bindingBody(body);
    const answer = await env.AI.run(model as Parameters<Ai["run"]>[0], sent.body as never, {
      ...(sent.direct
        ? {}
        : { gateway: { id: env.AI_GATEWAY_ID, metadata: { bench: runId, role, workload } } }),
      extraHeaders: {
        ...NO_TEXT_KEPT,
        ...(route?.provider ? { "cf-aig-allowed-providers": route.provider } : {}),
      },
      returnRawResponse: true,
    });
    return replyOf(model, answer);
  };
}
