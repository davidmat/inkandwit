/**
 * Issue #259: the Chat stream stops polling as soon as its reader goes away, and a Chat run that
 * ends always leaves its answer done or failed.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentRuntime } from "../src/agent/runtime";
import { chatFailure } from "../src/agent/tasks/chat";
import { Chat } from "../src/chat";
import { faux } from "./agent";
import { call, createUser, resetModels, testEnv } from "./helpers";

const runtime = agentRuntime(testEnv);
const librarian = (userId: string) => env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId));

beforeEach(() => {
  resetModels();
});

/** An answer that is still waiting to be written, with no run behind it. */
async function waiting() {
  const { id: userId, cookie } = await createUser();
  const { answer } = await new Chat(env.DB, userId).send("owner", "Is anyone there?");
  return { userId, cookie, answerId: answer.id };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("the Chat stream", () => {
  it("stops polling when the reader cancels it", async () => {
    const { cookie, answerId } = await waiting();
    const polls = vi.spyOn(Chat.prototype, "version");
    try {
      const response = await call(`/chat/${answerId}/stream`, { cookie });
      const reader = response.body?.getReader();
      if (!reader) throw new Error("no body");
      const first = new TextDecoder().decode((await reader.read()).value);
      expect(first).toMatch(/^event: message\n/);
      await reader.cancel();
      const after = polls.mock.calls.length;
      await pause(1_200);
      expect(polls.mock.calls.length).toBe(after);
    } finally {
      polls.mockRestore();
    }
  });

  it("stops polling when the request is aborted", async () => {
    const { cookie, answerId } = await waiting();
    const polls = vi.spyOn(Chat.prototype, "version");
    try {
      const abort = new AbortController();
      const response = await call(`/chat/${answerId}/stream`, { cookie, signal: abort.signal });
      const reader = response.body?.getReader();
      if (!reader) throw new Error("no body");
      await reader.read();
      abort.abort();
      // The stream ends without an error.
      for (;;) if ((await reader.read()).done) break;
      const after = polls.mock.calls.length;
      await pause(1_200);
      expect(polls.mock.calls.length).toBe(after);
    } finally {
      polls.mockRestore();
    }
  });
});

describe("a Chat run that ends", () => {
  it("with no words fails its answer instead of leaving it being written", async () => {
    const { userId, answerId } = await waiting();
    faux.setResponses([fauxAssistantMessage("")]);
    const { runId } = await runtime.run(userId, { kind: "chat", answerId }, `chat:${answerId}`);
    await librarian(userId).settle(runId);
    const answer = await new Chat(env.DB, userId).message(answerId);
    expect(answer).toMatchObject({ status: "failed", body: chatFailure({}) });
  });

  it("that cannot settle its answer stays unscored, so it is settled again later", async () => {
    const { userId, answerId } = await waiting();
    faux.setResponses([fauxAssistantMessage("")]);
    const fail = vi.spyOn(Chat.prototype, "fail").mockRejectedValue(new Error("D1 is busy"));
    let runId: string;
    try {
      ({ runId } = await runtime.run(userId, { kind: "chat", answerId }, `chat:${answerId}`));
      await librarian(userId).settle(runId);
    } finally {
      fail.mockRestore();
    }
    const scoredAt = () =>
      runInDurableObject(librarian(userId), (_instance, state) =>
        state.storage.sql
          .exec<{ scored_at: number | null }>(
            "SELECT scored_at FROM librarian_runs WHERE id = ?",
            runId,
          )
          .one(),
      );
    expect((await scoredAt()).scored_at).toBeNull();
    expect(await new Chat(env.DB, userId).message(answerId)).toMatchObject({ status: "answering" });

    // As after an eviction: the run is older than the object, so the fallback picks it up.
    await runInDurableObject(librarian(userId), (instance) => {
      (instance as unknown as { wokeAt: number }).wokeAt = Date.now() + 1000;
    });
    await librarian(userId).scoreFinished();
    expect((await scoredAt()).scored_at).not.toBeNull();
    expect(await new Chat(env.DB, userId).message(answerId)).toMatchObject({ status: "failed" });
  });
});
