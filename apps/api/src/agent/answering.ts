/**
 * A Chat answer while it is being written (decision 1814). The Librarian's object holds it in
 * memory as the model writes, and whoever follows the answer is given it from there, piece by
 * piece, without a read of the database. What is stored is for a reader who comes late: a partial
 * every two seconds, and the whole answer at the end.
 */
import { ANSWER_TIMEOUT_MS, Chat } from "../chat";
import { now } from "../util";
import { type AgentRuntime, agentRuntime } from "./runtime";

/** An answer as it stands: its text so far, and what the Librarian did for it. */
export interface Writing {
  body: string;
  steps: string[];
}

/** One line of the stream from the object to the route: how it stands now, or that it is over. */
export type WritingLine = Writing | { end: true };

/** The answers being written in this object, by the id of their message. */
export class LiveAnswers {
  private readonly live = new Map<
    string,
    { now: Writing; version: number; ended: boolean; wake: Set<() => void> }
  >();

  /** An answer's writing begins, or goes on after this object was away. */
  begin(answerId: string): void {
    if (this.live.has(answerId)) return;
    this.live.set(answerId, {
      now: { body: "", steps: [] },
      version: 0,
      ended: false,
      wake: new Set(),
    });
  }

  /** What was done for the answer before it was followed here, unless more was done since. */
  resume(answerId: string, steps: string[]): void {
    if (this.live.get(answerId)?.now.steps.length === 0) this.addSteps(answerId, steps);
  }

  has(answerId: string): boolean {
    return this.live.has(answerId);
  }

  /** The text so far; empty when a turn's words were not the answer after all. */
  write(answerId: string, body: string): void {
    const answer = this.live.get(answerId);
    if (answer && answer.now.body !== body) this.change(answerId, { ...answer.now, body });
  }

  addSteps(answerId: string, steps: string[]): void {
    const answer = this.live.get(answerId);
    if (answer && steps.length)
      this.change(answerId, { body: "", steps: [...answer.now.steps, ...steps].slice(-40) });
  }

  /** The stored message is done or failed: whoever follows reads it there. */
  end(answerId: string): void {
    const answer = this.live.get(answerId);
    if (!answer) return;
    answer.ended = true;
    this.live.delete(answerId);
    for (const wake of answer.wake) wake();
  }

  private change(answerId: string, to: Writing): void {
    const answer = this.live.get(answerId);
    if (!answer) return;
    answer.now = to;
    answer.version++;
    for (const wake of answer.wake) wake();
  }

  /**
   * The answer as lines of JSON, each how it stands, from now until it is over. A reader slower
   * than the model misses steps between and never the last. Null: it is not being written here.
   */
  follow(answerId: string): ReadableStream<Uint8Array> | null {
    const answer = this.live.get(answerId);
    if (!answer) return null;
    const { readable, writable } = new IdentityTransformStream();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();
    const send = (line: WritingLine) => writer.write(encoder.encode(`${JSON.stringify(line)}\n`));
    const pump = async () => {
      let sent = -1;
      while (!answer.ended) {
        if (answer.version !== sent) {
          sent = answer.version;
          await send(answer.now);
        } else
          await new Promise<void>((resolve) => {
            const wake = () => {
              answer.wake.delete(wake);
              resolve();
            };
            answer.wake.add(wake);
          });
      }
      await send({ end: true });
      await writer.close();
    };
    // A reader that went away ends its own stream and nobody else's.
    void pump().catch(() => {});
    return readable;
  }
}

/** The lines of such a stream, until it ends or its reader is cancelled. */
export async function* linesOf(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): AsyncGenerator<WritingLine> {
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    rest += decoder.decode(value, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) yield JSON.parse(line) as WritingLine;
  }
}

/**
 * Marks the answers whose run was lost (decision 1813): nothing was written to them for
 * `ANSWER_TIMEOUT_MS`, and the Librarian's object does not know their run as one that goes on.
 * Every way to read an answer asks this first: the list, a message and the stream. One read of the
 * database, unless there is such an answer.
 */
export async function expireAnswers(
  env: Env,
  userId: string,
  answerId?: string,
  at = now(),
  runtime: AgentRuntime = agentRuntime(env),
): Promise<void> {
  const chat = new Chat(env.DB, userId);
  for (const id of await chat.overdue(at, answerId)) {
    // An object that does not answer says nothing about the run: it is asked at the next read.
    const going = await runtime.answering(userId, id).catch(() => true);
    if (!going) await chat.lost(id);
  }
}

/** Whether an answer last written to at `updatedAt` is one to ask about. */
export const isOverdue = (updatedAt: number, at = now()): boolean =>
  updatedAt < at - ANSWER_TIMEOUT_MS;
