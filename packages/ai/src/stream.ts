/**
 * A video model's answer, read while it is written (decision 2000). What a talk of some hours takes
 * goes by what is said in it, and an answer waited for as a whole is lost whole at its deadline. Read
 * as it comes, it can be ended once it holds what was asked, and what came by then is kept when its
 * time is up.
 */
import { CallTimedOut } from "./deadline.ts";
import { CallFailed } from "./fault.ts";

/** Why an answer was ended before the model had: it held what was asked, or its time was up. */
export type Stopped = "enough" | "time";

/** How an answer is read as it is written. */
export interface Listening {
  /** Whether what was written so far holds all that was asked for. */
  enough: (text: string) => boolean;
}

/** An answer is ended after this long, which is before the call's own deadline (`watch`). */
export const LISTEN_MS = 7 * 60_000;

interface Piece {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    finishReason?: string;
  }[];
  usageMetadata?: Record<string, unknown>;
  error?: { code?: unknown; message?: unknown };
}

/** The same shape as an answer that came in one: what reads that reads this. */
export interface Written {
  candidates: { content: { parts: { text: string }[] }; finishReason?: string }[];
  usageMetadata?: Record<string, unknown>;
  stopped?: Stopped;
}

/** Reads Gemini's server-sent events to their end, or to where the answer is ended here. */
export async function readAsWritten(
  model: string,
  body: ReadableStream<Uint8Array>,
  { enough }: Listening,
  ms = LISTEN_MS,
): Promise<Written> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  let text = "";
  let usageMetadata: Record<string, unknown> | undefined;
  let finishReason: string | undefined;
  let stopped: Stopped | undefined;

  const take = (line: string) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    const piece = JSON.parse(data) as Piece;
    if (piece.error) {
      const { code, message } = piece.error;
      throw new CallFailed(
        model,
        typeof code === "number" ? code : 502,
        typeof message === "string" ? message.slice(0, 300) : "",
      );
    }
    const candidate = piece.candidates?.[0];
    for (const part of candidate?.content?.parts ?? [])
      if (!part.thought && part.text) text += part.text;
    // Each piece counts the whole answer up to there.
    usageMetadata = piece.usageMetadata ?? usageMetadata;
    finishReason = candidate?.finishReason ?? finishReason;
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), ms);
  });
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), late]);
      if (next === "late") {
        // Silent until now: there is nothing to keep.
        if (!text) throw new CallTimedOut("the watch call");
        stopped = "time";
        break;
      }
      rest += next.done ? decoder.decode() : decoder.decode(next.value, { stream: true });
      const lines = rest.split(/\r?\n/);
      rest = next.done ? "" : (lines.pop() ?? "");
      for (const line of lines) take(line);
      if (next.done) break;
      if (!finishReason && enough(text)) {
        stopped = "enough";
        break;
      }
    }
  } finally {
    clearTimeout(timer);
    // Ends the call where it was left early; one that is over has nothing to cancel.
    reader.cancel().catch(() => {});
  }
  return {
    candidates: [{ content: { parts: [{ text }] }, ...(finishReason ? { finishReason } : {}) }],
    ...(usageMetadata ? { usageMetadata } : {}),
    ...(stopped ? { stopped } : {}),
  };
}

/** What a streamed call answered: its events read as they come, or a fault as any other call's. */
export function eventsOf(answer: unknown): ReadableStream<Uint8Array> | null {
  if (answer instanceof ReadableStream) return answer as ReadableStream<Uint8Array>;
  if (
    answer instanceof Response &&
    answer.ok &&
    answer.body &&
    answer.headers.get("content-type")?.includes("text/event-stream")
  )
    return answer.body;
  return null;
}
