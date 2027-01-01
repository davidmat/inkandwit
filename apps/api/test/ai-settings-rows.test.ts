import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { effectiveConfig, forgetSettings, storedSettings } from "../src/ai";
import { createUser, testEnv } from "./helpers";

afterEach(async () => {
  await env.DB.prepare("DELETE FROM ai_settings WHERE workload = 'summarise'").run();
  forgetSettings();
});

describe("stored AI settings", () => {
  it("leaves out a row that is not JSON instead of failing every call (#265)", async () => {
    const { id } = await createUser();
    await env.DB.prepare(
      "INSERT INTO ai_settings (workload, setting, updated_by, updated_at) VALUES ('summarise', '{not json', ?, 1)",
    )
      .bind(id)
      .run();
    const stored = await storedSettings(env.DB);
    expect(stored.has("summarise")).toBe(false);
  });

  it("charges a model set before the list had its cache prices as the list does now", async () => {
    const { id } = await createUser();
    const store = async (price: { input: number; output: number }) => {
      await env.DB.prepare(
        "INSERT OR REPLACE INTO ai_settings (workload, setting, updated_by, updated_at) VALUES ('summarise', ?, ?, 1)",
      )
        .bind(JSON.stringify({ kind: "chat", model: "anthropic/claude-haiku-5.5", price }), id)
        .run();
      return (await effectiveConfig(testEnv, { fresh: true })).prices.summarise;
    };
    expect(await store({ input: 0.1, output: 0.5 })).toMatchObject({
      cacheRead: 0.01,
      cacheWrite: 0.125,
      above: { tokens: 100_000, input: 0.5 },
    });
    // A price of the admin's own stays as it was typed.
    expect(await store({ input: 0.2, output: 0.5 })).toEqual({ input: 0.2, output: 0.5 });
  });
});
