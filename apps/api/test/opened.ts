/**
 * What the sessions of an account opened elsewhere (`endWhatWasOpened`): one of each, so that a
 * test of what ends the sessions can say whether these ended too.
 */
import { env } from "cloudflare:test";
import { AssistantService } from "../src/assistant-service";
import { newId, randomToken } from "../src/util";
import { testEnv } from "./helpers";

const TICKETS = {
  assistant_sign_ins: "user_id",
  extension_sign_ins: "user_id",
  bench_sign_ins: "user_id",
  admin_sign_ins: "admin_id",
  admin_sessions: "admin_id",
} as const;

const service = () =>
  new AssistantService(
    { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext,
    testEnv,
  );

/** Connects an assistant to the account and puts a row in each table of hand-offs. */
export async function openEverything(userId: string) {
  const [at, assistant] = [Date.now(), newId()];
  const until = at + 600_000;
  const row = (table: string, values: Record<string, string | number>) =>
    env.DB.prepare(
      `INSERT INTO ${table} (${Object.keys(values).join(", ")}) VALUES (${Object.keys(values)
        .map(() => "?")
        .join(", ")})`,
    ).bind(...Object.values(values));
  const ticket = { ticket_hash: "", expires_at: until, created_at: at };
  await env.DB.batch([
    row("assistant_connections", {
      id: assistant,
      user_id: userId,
      client_name: "Claude",
      connected_at: at,
      last_used_at: at,
    }),
    row("assistant_sign_ins", {
      ...ticket,
      ticket_hash: randomToken(),
      user_id: userId,
      request_hash: "r",
    }),
    row("extension_sign_ins", {
      code_hash: randomToken(),
      user_id: userId,
      expires_at: until,
      created_at: at,
      origin: "chrome-extension://x",
    }),
    row("bench_sign_ins", {
      ...ticket,
      ticket_hash: randomToken(),
      user_id: userId,
      state_hash: "s",
    }),
    row("admin_sign_ins", {
      ...ticket,
      ticket_hash: randomToken(),
      admin_id: userId,
      state_hash: "s",
    }),
    row("admin_sessions", {
      token_hash: randomToken(),
      admin_id: userId,
      expires_at: until,
      created_at: at,
    }),
  ]);
  /** What of it still opens something, by name; nothing once all of it ended. */
  return async (): Promise<string[]> => {
    const open: string[] = [];
    if (await service().userActive(userId, { id: assistant, clientName: "Claude" }))
      open.push("assistant");
    for (const [table, column] of Object.entries(TICKETS))
      if (
        await env.DB.prepare(`SELECT 1 AS open FROM ${table} WHERE ${column} = ?`)
          .bind(userId)
          .first()
      )
        open.push(table);
    return open;
  };
}

export const EVERYTHING = ["assistant", ...Object.keys(TICKETS)];
