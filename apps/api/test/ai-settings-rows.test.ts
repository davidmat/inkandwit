import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { forgetSettings, storedSettings } from "../src/ai";
import { createUser } from "./helpers";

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
});
