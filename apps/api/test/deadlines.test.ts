/**
 * An outside service that never answers (#825, decision 1515): each kind of call ends at its
 * deadline, as a failure that can pass, and is counted as a service that could not be reached.
 */
import { env } from "cloudflare:test";
import { CALL_DEADLINE_MS, CallTimedOut, WORKLOADS, withDeadline } from "@library/ai";
import { integrationFigures } from "@library/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gatewayRunner, modelsFor } from "../src/ai";
import { RENDERING_DEADLINE_MS, renderPage } from "../src/integrations/rendering";
import { X_FILE_TIMEOUT_MS, X_TIMEOUT_MS, XApi } from "../src/integrations/x-api";
import { runXCompliance } from "../src/integrations/x-compliance";
import { createUser } from "./helpers";

const realTimeout = setTimeout;
const silent = () => new Promise<never>(() => {});

/** Runs a call that never answers up to just before its deadline, and then past it. */
async function pastDeadline(ms: number, call: () => Promise<unknown>): Promise<Error> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let ended: unknown = null;
  const done = call().then(
    () => {
      ended = new Error("it answered");
    },
    (error) => {
      ended = error;
    },
  );
  // By the real clock: `vi.waitFor` would move the fake one.
  while (!vi.getTimerCount()) await new Promise((go) => realTimeout(go, 5));
  await vi.advanceTimersByTimeAsync(ms - 1);
  expect(ended).toBeNull();
  await vi.advanceTimersByTimeAsync(1);
  vi.useRealTimers();
  await done;
  return ended as Error;
}

/** `AbortSignal.timeout`, at once, with what each was asked for. */
function signalsAtOnce(): number[] {
  const asked: number[] = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    asked.push(ms);
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), 5);
    return controller.signal;
  });
  return asked;
}

/** A fetch whose answer never comes, and which heeds its signal as the real one does. */
const silentFetch = (_: unknown, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  });

async function counted(id: "rendering" | "transcripts") {
  const names = integrationFigures(id);
  const sum = async (metric: string) =>
    (
      await env.DB.prepare("SELECT COALESCE(SUM(value), 0) AS n FROM stat_days WHERE metric = ?")
        .bind(metric)
        .first<{ n: number }>()
    )?.n ?? 0;
  const state = await env.DB.prepare("SELECT last_failure FROM integration_state WHERE id = ?")
    .bind(id)
    .first<{ last_failure: string | null }>();
  return { failed: await sum(names.failed), last: state?.last_failure };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a call that never answers", () => {
  it("is ended for a model, and is on the bill as if it had answered in full", async () => {
    const user = await createUser();
    let signal: AbortSignal | undefined;
    const AI = {
      run: (_model: string, _body: unknown, options: AiOptions) => {
        signal = options.signal;
        return silent();
      },
    };
    const models = await modelsFor(
      env,
      user.id,
      gatewayRunner({ AI: AI as never, AI_GATEWAY_ID: "library" }, user.id),
    );
    const before = await counted("transcripts");
    const error = await pastDeadline(CALL_DEADLINE_MS.transcribe, () =>
      models.transcribe(new Uint8Array(160_000), "essential"),
    );
    expect(error).toBeInstanceOf(CallTimedOut);
    expect(signal?.aborted).toBe(true);
    expect(await counted("transcripts")).toEqual({
      failed: before.failed + 1,
      last: "unreachable",
    });
    // Ten seconds of sound.
    const { results } = await env.DB.prepare(
      "SELECT workload, input_units FROM usage WHERE user_id = ?",
    )
      .bind(user.id)
      .all();
    expect(results).toEqual([{ workload: "transcribe", input_units: 10 }]);
  });

  it("has a deadline for every workload, two of them inside a stage's lease", () => {
    for (const workload of WORKLOADS) {
      expect(CALL_DEADLINE_MS[workload]).toBeGreaterThanOrEqual(30_000);
      // A model and its fallback; a video's model has none.
      const calls = workload === "watch" ? 1 : 2;
      expect(calls * CALL_DEADLINE_MS[workload], workload).toBeLessThan(15 * 60_000);
    }
  });

  it("is ended for page rendering", async () => {
    const before = await counted("rendering");
    const error = await pastDeadline(RENDERING_DEADLINE_MS, () =>
      renderPage({ BROWSER: { quickAction: silent } as never, DB: env.DB }, "https://example.com/"),
    );
    expect(error.message).toBe("page rendering timed out");
    expect(await counted("rendering")).toEqual({ failed: before.failed + 1, last: "unreachable" });
  });

  it("is ended for X's API, also when its answer stops halfway", async () => {
    const asked = signalsAtOnce();
    const seen: number[] = [];
    const observe = async (_ms: number, status: number) => {
      seen.push(status);
    };
    const halfway: typeof fetch = async (_, init) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"data":'));
            init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
          },
        }),
      );
    for (const never of [silentFetch as typeof fetch, halfway])
      await expect(new XApi("key", never, 100, observe).lookup("12345")).rejects.toMatchObject({
        status: 0,
      });
    expect(seen).toEqual([0, 0]);
    expect(asked).toEqual([X_TIMEOUT_MS, X_TIMEOUT_MS]);
  });

  it("is ended for the files of X's compliance check, which is tried again", async () => {
    const asked = signalsAtOnce();
    const id = `silent-${crypto.randomUUID()}`;
    await env.DB.prepare(
      "INSERT INTO x_compliance_jobs (id, status, download_url, post_count, created_at) VALUES (?, 'uploaded', 'https://files.example.com/a', 1, 1)",
    )
      .bind(id)
      .run();
    try {
      const api = new XApi("key", async () => Response.json({ data: { status: "complete" } }));
      await expect(runXCompliance(env, api, silentFetch as typeof fetch, false, 2)).rejects.toThrow(
        "compliance download failed",
      );
      expect(asked).toEqual([X_TIMEOUT_MS, X_FILE_TIMEOUT_MS]);
      // Still waiting to be collected, not given up.
      expect(
        await env.DB.prepare("SELECT status FROM x_compliance_jobs WHERE id = ?").bind(id).first(),
      ).toEqual({ status: "uploaded" });
    } finally {
      await env.DB.prepare("DELETE FROM x_compliance_jobs WHERE id = ?").bind(id).run();
    }
  });

  it("leaves an answer in time, and its failure, as they are", async () => {
    expect(await withDeadline("it", 1000, async () => 7)).toBe(7);
    await expect(
      withDeadline("it", 1000, async () => {
        throw new Error("its own");
      }),
    ).rejects.toThrow("its own");
  });
});

describe("a transcript of a video (#1271)", () => {
  it("is asked for as a stream and read while it is written", async () => {
    const sent: unknown[] = [];
    const event = (text: string) =>
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })}\n\n`;
    const answer = () => {
      const events = event('{"segments":[{"start":1,') + event('"end":2,"text":"Hello."}]}');
      return new Response(events, { headers: { "content-type": "text/event-stream" } });
    };
    const AI = {
      run: async (_: string, body: unknown) => {
        sent.push(body);
        return answer();
      },
    } as unknown as Ai;
    const run = gatewayRunner({ AI, AI_GATEWAY_ID: "library" }, "nobody");
    const listening = { enough: () => false };
    const reply = await run("google/some-model", { contents: [] }, "watch", { listening });
    expect(sent).toEqual([{ contents: [], stream: true }]);
    expect(reply).toMatchObject({
      candidates: [
        { content: { parts: [{ text: '{"segments":[{"start":1,"end":2,"text":"Hello."}]}' }] } },
      ],
    });
  });
});
