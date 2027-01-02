/**
 * An answer as it is written, for the page that shows it: server-sent events, each the whole
 * message as it stands, until it is done or failed (decision 268). The pieces come from the
 * Librarian's object, which holds the answer while the model writes it (decision 1814): the
 * database is read once at the start and once at the end. Where no run is writing it there (the
 * object was evicted and has not taken the run up again), the stored message is looked at twice a
 * second instead. A reader that goes away loses nothing: the answer is stored.
 */
import type { ChatMessage } from "@library/schema";
import { expireAnswers, isOverdue, linesOf } from "./agent/answering";
import { type AgentRuntime, agentRuntime } from "./agent/runtime";
import { Timing } from "./agent/timing";
import { Chat } from "./chat";

/** How long one Chat stream stays open. The page opens another when the answer is not done. */
const STREAM_FOR_MS = 5 * 60_000;
/** How often the stored answer is looked at, and how many looks go by before the object is asked. */
const STREAM_POLL_MS = 500;
const LOOKS = 5;

const isOver = (message: ChatMessage) => message.status === "done" || message.status === "failed";

export async function chatStream(
  env: Env,
  userId: string,
  id: string,
  signal: AbortSignal,
  runtime: AgentRuntime = agentRuntime(env),
): Promise<Response | null> {
  const chat = new Chat(env.DB, userId);
  const first = await chat.message(id);
  if (!first) return null;
  const encoder = new TextEncoder();
  // Everything stops as soon as the reader goes away (the stream is cancelled or the request is
  // aborted), instead of going on until the deadline (issue #259).
  let stopped = false;
  let gone = false;
  let wake: (() => void) | null = null;
  const stop = () => {
    stopped = true;
    wake?.();
  };
  const leave = () => {
    gone = true;
    stop();
  };
  signal.addEventListener("abort", leave, { once: true });
  const pause = () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, STREAM_POLL_MS);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const deadline = setTimeout(stop, STREAM_FOR_MS);
      const timing = new Timing("route");
      let last = first;
      const send = (text: string) => {
        if (!gone) controller.enqueue(encoder.encode(text));
      };
      const sendMessage = (message: ChatMessage) => {
        last = message;
        send(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
      };

      /** Sends the pieces as the object hands them on; false when it has none to give. */
      const follow = async (): Promise<boolean> => {
        const pieces = await runtime.follow(userId, id).catch(() => null);
        if (!pieces) return false;
        const reader = pieces.getReader();
        wake = () => void reader.cancel().catch(() => {});
        if (stopped) wake();
        try {
          for await (const line of linesOf(reader)) {
            if (stopped || "end" in line) return true;
            if (line.body === last.body && line.steps.length === last.steps.length) continue;
            if (line.body !== last.body && line.body) timing.piece();
            sendMessage({ ...last, ...line, status: "answering" });
          }
        } catch {
          // The object went away with the answer half written: the stored one goes on.
        }
        return stopped;
      };

      /** Looks at the stored answer a few times; true once it is over. */
      const look = async (): Promise<boolean> => {
        let seen: string | null = null;
        for (let n = 0; n < LOOKS && !stopped; n++) {
          // One query a look; the whole message (several) only when more than its text changed.
          const version = await chat.version(id);
          if (version === null) return true;
          if (isOverdue(version.updatedAt)) await expireAnswers(env, userId, id);
          if (version.key !== seen) {
            const message = await chat.message(id);
            if (!message) return true;
            if (seen !== null || JSON.stringify(message) !== JSON.stringify(last))
              sendMessage(message);
            seen = version.key;
            if (isOver(message)) return true;
          } else if (version.body !== last.body) sendMessage({ ...last, body: version.body });
          await pause();
        }
        return false;
      };

      try {
        sendMessage(first);
        let over = isOver(first);
        while (!over && !stopped) {
          if (await follow()) {
            if (stopped) break;
            const message = await chat.message(id);
            if (message) sendMessage(message);
            over = !message || isOver(message);
          } else over = await look();
        }
        send("event: end\ndata: {}\n\n");
      } catch (error) {
        // A failed read ends the stream; the page reconnects or reads the message itself.
        if (!gone) console.warn("chat stream ended early", id, error);
      } finally {
        stopped = true;
        clearTimeout(deadline);
        timing.end();
        signal.removeEventListener("abort", leave);
        // A cancelled stream is closed already; one whose request was aborted is closed here.
        if (!cancelled) controller.close();
      }
    },
    cancel() {
      cancelled = true;
      leave();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}
