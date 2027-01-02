/** What watches or listens has a queue of its own, so that no save waits for it (decision 1987). */
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { type PipelineMessage, passSlow } from "../src/pipeline";
import { testEnv } from "./helpers";

const of = { userId: "nobody", itemId: "nothing" };
const WORK: PipelineMessage[] = [
  { stage: "transcribe", ...of },
  { stage: "snapshot", ...of },
  { stage: "media", ...of, src: "https://example.com/a.mp3", requested: false },
  { stage: "visual", ...of, requested: true },
  { stage: "enrich", ...of },
];

function batchOf(queue: string, bodies: PipelineMessage[]) {
  const acked: string[] = [];
  const messages = bodies.map((body, i) => ({
    id: String(i),
    timestamp: new Date(),
    body,
    attempts: 1,
    ack: () => acked.push(body.stage),
    retry: () => {},
  }));
  return { acked, batch: { queue, messages } as unknown as MessageBatch<PipelineMessage> };
}

function slowQueue(takes = true) {
  const sent: string[] = [];
  const send = async (body: PipelineMessage) => {
    if (!takes) throw new Error("away");
    sent.push(body.stage);
  };
  return { sent, env: { ...testEnv, SLOW: { send } as unknown as Queue } };
}

describe("the slow queue", () => {
  it("is handed what watches or listens, and the rest is done at once", async () => {
    const { sent, env } = slowQueue();
    const { acked, batch } = batchOf("library-staging-ingest", WORK);
    const rest = await passSlow(batch.messages, env);
    expect(sent).toEqual(["transcribe", "media", "visual"]);
    expect(acked).toEqual(sent);
    expect(rest.map((message) => message.body.stage)).toEqual(["snapshot", "enrich"]);
  });

  it("keeps the work when the other queue takes nothing", async () => {
    const { env } = slowQueue(false);
    const { acked, batch } = batchOf("library-staging-ingest", WORK);
    expect(await passSlow(batch.messages, env)).toHaveLength(WORK.length);
    expect(acked).toEqual([]);
  });

  it("is where the work is done, and not sent on again", async () => {
    for (const [queue, handedOn] of [
      ["library-staging-ingest", 1],
      ["library-staging-slow", 0],
    ] as const) {
      const { sent, env } = slowQueue();
      // Its item is not there, so the stage has nothing to do and the message is done.
      const { acked, batch } = batchOf(queue, WORK.slice(0, 1));
      await worker.queue?.(batch, env);
      expect(sent, queue).toHaveLength(handedOn);
      expect(acked, queue).toEqual(["transcribe"]);
    }
  });
});
