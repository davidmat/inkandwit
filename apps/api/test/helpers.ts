import { env } from "cloudflare:test";
import { app } from "../src/index";
import { handleBatch, type PipelineMessage, type StageDeps } from "../src/pipeline";
import { newId, randomToken, sha256Hex } from "../src/util";
import { FakeGateway, FakeVectors } from "./models";

export const API = "https://api.test";
export const WEB_ORIGIN = env.WEB_ORIGIN;

/** Queue messages the API sent, held so a test decides when the pipeline runs. */
export const queued: PipelineMessage[] = [];

/** The model stand-in and vector index every test shares; reset with `resetModels()`. */
export let gateway = new FakeGateway();
export const vectors = new FakeVectors();

export function resetModels(): FakeGateway {
  gateway = new FakeGateway();
  testEnv.AI = gateway.binding as unknown as Ai;
  vectors.vectors.clear();
  return gateway;
}

export const testEnv: Env = {
  ...env,
  AI: gateway.binding as unknown as Ai,
  VECTORS: vectors as unknown as VectorizeIndex,
  INGEST: {
    async send(body: PipelineMessage) {
      queued.push(body);
    },
    async sendBatch(messages: Iterable<{ body: PipelineMessage }>) {
      for (const message of messages) queued.push(message.body);
    },
    async metrics() {
      return { backlogCount: queued.length, backlogBytes: 0 };
    },
  } as unknown as Queue,
};

/** Work the API handed to `waitUntil`; `await settleBackground()` waits for it. */
const background: Promise<unknown>[] = [];
export async function settleBackground(): Promise<void> {
  while (background.length) await Promise.allSettled(background.splice(0));
}

const ctx = {
  waitUntil(promise: Promise<unknown>) {
    background.push(promise);
  },
  passThroughOnException() {},
  props: {},
} as unknown as ExecutionContext;

/** Calls the API Worker in-process. */
/**
 * Calls the API as the web app would. Pass `environment` to swap a binding for this call only:
 * the files share one runtime, so changing `testEnv` would reach the other files' tests.
 */
export async function call(
  path: string,
  init: RequestInit & { cookie?: string } = {},
  environment: Env = testEnv,
) {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("Cookie", init.cookie);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (init.method && init.method !== "GET" && !headers.has("Origin"))
    headers.set("Origin", WEB_ORIGIN);
  return app.fetch(new Request(new URL(path, API), { ...init, headers }), environment, ctx);
}

export async function createInvite(
  expiresInMs = 7 * 24 * 3600_000,
  forUser: string | null = null,
): Promise<string> {
  const token = randomToken();
  await env.DB.prepare(
    "INSERT INTO invites (id, token_hash, created_at, expires_at, user_id) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(newId(), await sha256Hex(token), Date.now(), Date.now() + expiresInMs, forUser)
    .run();
  return token;
}

/** A signed-in user created directly in the database, for tests that are not about sign-in. */
export async function createUser(name = "Test user"): Promise<{ id: string; cookie: string }> {
  const id = newId();
  const inviteId = newId();
  const token = randomToken();
  const at = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO invites (id, token_hash, created_at, expires_at, used_at, used_by) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(inviteId, await sha256Hex(randomToken()), at, at + 1, at, id),
    env.DB.prepare(
      // Seen now, as a member who has just signed in is: the Librarian's own runs wait for one who
      // stays away (decision 990), and a test of that sets `seen_at` itself.
      "INSERT INTO users (id, name, invite_id, created_at, updated_at, seen_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(id, name, inviteId, at, at, at),
    env.DB.prepare(
      "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
    ).bind(await sha256Hex(token), id, at, at + 3600_000),
  ]);
  return { id, cookie: `__Host-session=${token}` };
}

/**
 * Marks a user's sessions as begun by a passkey that checked who was using it (a fingerprint, a
 * face or a PIN) at this time, which `createUser`'s session is not.
 */
export async function passkeyChecked(userId: string, at = Date.now()) {
  await env.DB.prepare("UPDATE sessions SET passkey_at = ? WHERE user_id = ?")
    .bind(at, userId)
    .run();
}

export const noFetch: StageDeps = {
  fetchPage: async (url) => {
    throw new Error(`unexpected server fetch of ${url}`);
  },
  fetchFile: async (url) => {
    throw new Error(`unexpected fetch of a file at ${url}`);
  },
  followLink: async (url) => {
    throw new Error(`unexpected look at where ${url} leads`);
  },
  // A page a site refuses is looked for in its feed (decision 1970): none is there.
  fetchSource: async () => new Response("", { status: 404 }),
  runner: () => (model, body, workload) => gateway.runner(model, body, workload),
};

/** Runs every queued pipeline message (and those they queue) until the queue is empty. */
export async function drainQueue(
  deps: StageDeps = noFetch,
  attempts = 1,
  environment: Env = testEnv,
) {
  const outcomes: { body: PipelineMessage; result: "ack" | "retry" }[] = [];
  while (queued.length) {
    const body = queued.shift() as PipelineMessage;
    let result: "ack" | "retry" = "ack";
    const message = {
      id: newId(),
      timestamp: new Date(),
      body,
      attempts,
      ack() {
        result = "ack";
      },
      retry() {
        result = "retry";
      },
    };
    await handleBatch(
      {
        queue: "test",
        messages: [message],
        ackAll() {},
        retryAll() {},
      } as unknown as MessageBatch<PipelineMessage>,
      environment,
      deps,
    );
    outcomes.push({ body, result });
  }
  return outcomes;
}

export function cookieFrom(response: Response): string {
  const header = response.headers.get("Set-Cookie") ?? "";
  const value = /__Host-session=([^;]+)/.exec(header)?.[1];
  if (!value) throw new Error("no session cookie");
  return `__Host-session=${value}`;
}

export const ARTICLE = `<!doctype html><html lang="en"><head><title>On saving things</title></head><body>
<nav><a href="/">Home</a></nav>
<article><h1>On saving things</h1>
${Array.from({ length: 6 }, (_, i) => `<p>Paragraph ${i} of an article the reader saved from their browser, long enough to pass the quality check.</p>`).join("\n")}
<pre><code class="language-ts">const saved = await library.save(url);\nconsole.log(saved.id);</code></pre>
</article></body></html>`;

/**
 * One of the portal's stored settings, set for as long as `during` runs and then put back as it
 * was. The settings are everyone's and the test files share one database, so a test that changes
 * one always goes through here.
 */
export async function withPortalSetting(key: string, value: string, during: () => Promise<void>) {
  const before = await env.DB.prepare("SELECT value FROM portal_settings WHERE key = ?")
    .bind(key)
    .first<{ value: string }>();
  const set = (to: string) =>
    env.DB.prepare(
      "INSERT INTO portal_settings (key, value, updated_at) VALUES (?, ?, 0) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
      .bind(key, to)
      .run();
  await set(value);
  try {
    await during();
  } finally {
    if (before) await set(before.value);
    else await env.DB.prepare("DELETE FROM portal_settings WHERE key = ?").bind(key).run();
  }
}
