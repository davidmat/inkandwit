/** An answer of the video model that is read while it is written (#1271, decision 2000). */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CallFailed,
  CallTimedOut,
  eventsOf,
  LISTEN_MS,
  readAsWritten,
  saidUntil,
} from "../src/index.ts";

const line = (start: number) => `{"start":${start},"end":${start + 9},"text":"Said at ${start}."},`;
const event = (text: string, output: number, more: object = {}) =>
  `data: ${JSON.stringify({
    candidates: [{ content: { parts: [{ text }] }, ...more }],
    usageMetadata: { promptTokenCount: 1_000, candidatesTokenCount: output },
  })}\r\n\r\n`;

/** A body that gives these pieces, and then ends or stays silent. */
function body(pieces: string[], ends = true) {
  const cancelled = vi.fn();
  const bytes = new TextEncoder();
  let at = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const piece = pieces[at++];
      if (piece !== undefined) controller.enqueue(bytes.encode(piece));
      else if (ends) controller.close();
      else return new Promise(() => {});
    },
    cancel: cancelled,
  });
  return { stream, cancelled };
}
const never = { enough: () => false };

afterEach(() => void vi.useRealTimers());

describe("an answer read while it is written", () => {
  it("is the same as one that came whole, however its bytes are cut", async () => {
    const all =
      event("Thïs ", 2) +
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "(a thought)", thought: true }] } }] })}\n\n` +
      event("is said.", 5, { finishReason: "STOP" });
    const bytes = new TextEncoder().encode(all);
    const cut = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
        controller.close();
      },
    });
    expect(await readAsWritten("m", cut, never)).toEqual({
      candidates: [{ content: { parts: [{ text: "Thïs is said." }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 1_000, candidatesTokenCount: 5 },
    });
  });

  it("is ended once it holds what was asked, and counts what was written by then", async () => {
    const { stream, cancelled } = body([event(line(10), 20), event(line(600), 40), event("x", 60)]);
    const read = await readAsWritten("m", stream, { enough: saidUntil({ start: 0, end: 600 }) });
    expect(read.stopped).toBe("enough");
    expect(read.candidates[0]?.content.parts[0]?.text).toBe(line(10) + line(600));
    expect(read.usageMetadata).toMatchObject({ candidatesTokenCount: 40 });
    expect(cancelled).toHaveBeenCalled();
  });

  it("keeps what came when its time is up, and times out when nothing did", async () => {
    vi.useFakeTimers();
    const some = body([event(line(10), 20)], false);
    const kept = readAsWritten("m", some.stream, never);
    const silent = readAsWritten("m", body([], false).stream, never);
    const failed = expect(silent).rejects.toBeInstanceOf(CallTimedOut);
    await vi.advanceTimersByTimeAsync(LISTEN_MS);
    expect(await kept).toMatchObject({ stopped: "time" });
    expect(some.cancelled).toHaveBeenCalled();
    await failed;
  });

  it("is a fault when the provider says so part way", async () => {
    const fault = `data: ${JSON.stringify({ error: { code: 503, message: "overloaded" } })}\n\n`;
    const read = readAsWritten("m", body([event("a", 1), fault]).stream, never);
    await expect(read).rejects.toMatchObject({ status: 503 });
    await expect(read).rejects.toBeInstanceOf(CallFailed);
  });

  it("is only read so when the call answered with events", () => {
    const of = (type: string, status = 200) =>
      eventsOf(new Response("x", { status, headers: { "content-type": type } }));
    expect(of("text/event-stream; charset=utf-8")).not.toBeNull();
    expect(of("application/json")).toBeNull();
    expect(of("text/event-stream", 500)).toBeNull();
  });
});

it("knows by the last time written, as a number or a clock, how far an answer has come", () => {
  const until = saidUntil({ start: 1_800, end: 3_600 });
  expect(until('{"start": 3599, "end"')).toBe(false);
  expect(until('{"start": "1:00:00", "end"')).toBe(true);
  expect(until(line(3_600))).toBe(true);
  expect(until("")).toBe(false);
  // Times that count from the stretch's own start.
  expect(until(line(5) + line(1_790))).toBe(false);
  expect(until(line(5) + line(1_800))).toBe(true);
});
