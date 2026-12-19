import { env } from "cloudflare:test";
import { WORKLOADS } from "@library/ai";
import { describe, expect, it } from "vitest";
import { workloadConfig } from "../src/ai";

/**
 * Model identifiers live in configuration only (CLAUDE.md; decision 29): the Worker's WORKLOADS
 * variable, the admin page's catalogue and its settings. Application code names workload aliases.
 */
// A route's address that begins with a slash, as signing in with Google has (`/auth/google/…`,
// decision 816), is no model: a model's name never follows one.
const MODEL_ID =
  /@cf\/|(?<!@|\/auth\/|"\/)\b(openai|anthropic|google|typesafe|cloudflare|meta|mistral|qwen|baai)\/[\w.-]+|\bclaude-(opus|sonnet|haiku|fable)|\bgpt-\d|\bgemini-(\d|decision)|\bjev\b|\bclef\b|text-embedding-|\bbge-m3\b/i;

describe("workload aliases", () => {
  it("no model identifier appears in application code", () => {
    const sources: Record<string, string> = {
      ...import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }),
      ...import.meta.glob("../../../packages/*/src/**/*.ts", {
        query: "?raw",
        import: "default",
        eager: true,
      }),
      ...import.meta.glob("../../web/src/**/*.{ts,tsx}", {
        query: "?raw",
        import: "default",
        eager: true,
      }),
      ...import.meta.glob("../../extension/src/**/*.ts", {
        query: "?raw",
        import: "default",
        eager: true,
      }),
    };
    expect(Object.keys(sources).length).toBeGreaterThan(40);
    const offending = Object.entries(sources).flatMap(([file, text]) =>
      text
        .split("\n")
        .filter((line) => MODEL_ID.test(line))
        .map((line) => `${file}: ${line.trim()}`),
    );
    expect(offending).toEqual([]);
  });

  it("every model call names a workload alias", () => {
    const sources: Record<string, string> = import.meta.glob("../src/**/*.ts", {
      query: "?raw",
      import: "default",
      eager: true,
    });
    // Only src/ai.ts touches the AI binding; everything else goes through Models.
    for (const [file, text] of Object.entries(sources))
      if (/\.AI\.run\(/.test(text)) expect(file).toMatch(/src\/ai\.ts$/);
  });

  it("the deployed configuration names a model and a price for every alias", () => {
    const config = workloadConfig(env);
    expect(config.decide.model).toBeTruthy();
    for (const chat of ["repair", "summarise", "relate", "agent"] as const)
      expect(config[chat]?.model, chat).toBeTruthy();
    expect(config.embed.dimensions).toBe(1024);
    for (const workload of WORKLOADS) expect(config.prices[workload], workload).toBeDefined();
  });
});
