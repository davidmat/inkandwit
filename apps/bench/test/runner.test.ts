/**
 * What the bench asks of the AI Gateway beside the call itself: every call, a web search too,
 * tells it to keep no text in its log (decisions 842 and 1032).
 */
import { NO_TEXT_KEPT } from "@library/ai";
import { expect, it } from "vitest";
import { benchRunner } from "../src/runner";

function gateway() {
  const sent: unknown[][] = [];
  const AI = {
    websearch: async (...args: unknown[]) => {
      sent.push(args);
      return Response.json({ results: [] });
    },
    run: async (...args: unknown[]) => {
      sent.push(args);
      return {};
    },
  } as unknown as Ai;
  return {
    sent,
    run: benchRunner({ AI, AI_GATEWAY_ID: "library" } as never, "run-1", "candidate"),
  };
}

it("a web search asks the gateway to keep no text of it", async () => {
  const { sent, run } = gateway();
  await run("exa", { query: "queues", limit: 5 }, "websearch");
  expect(sent).toEqual([
    [
      { gatewayId: "library", provider: "exa", query: "queues", limit: 5 },
      { extraHeaders: NO_TEXT_KEPT },
    ],
  ]);
});

it("a model call asks the same", async () => {
  const { sent, run } = gateway();
  await run("some/model", { messages: [] }, "summarise");
  expect(sent[0]?.[2]).toMatchObject({ extraHeaders: NO_TEXT_KEPT });
});
