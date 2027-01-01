import { env } from "cloudflare:test";
import { NO_TEXT_KEPT, WORKLOADS } from "@library/ai";
import { beforeAll, describe, expect, it } from "vitest";
import { catalogue } from "../src/admin";
import { agentKnows } from "../src/agent/metering";
import { workloadConfig } from "../src/ai";

/**
 * Model identifiers live in configuration only (CLAUDE.md; decision 29): the Worker's WORKLOADS
 * variable, the admin portal's catalogue and its settings. Application code names workload aliases.
 */
// A route's address that begins with a slash, as signing in with Google has (`/auth/google/…`,
// decision 816), is no model: a model's name never follows one.
const MODEL_ID =
  /@cf\/|(?<!@|\/auth\/|"\/)\b(openai|anthropic|google|typesafe|cloudflare|meta|mistral|qwen|baai)\/[\w.-]+|\bclaude-(opus|sonnet|haiku|fable)|\bgpt-\d|\bgemini-(\d|decision)|\bjev\b|\bclef\b|text-embedding-|\bbge-m3\b/i;

// The harness is loaded when it is first asked for, and then transformed whole. In a run of these
// few files nothing did that before, and on a busy runner it took longer than a test may.
beforeAll(() => agentKnows(env, "none"), 90_000);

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

  it("no call through the AI Gateway leaves its text there (criterion 15)", () => {
    // A request's and an answer's text is a member's library. The gateway is told, with every
    // call, to keep the call's figures and none of its text (decision 842); the Librarian's
    // adapter takes no header for a session's calls, so its calls are not logged there at all.
    const sources: Record<string, string> = {
      ...import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }),
      ...import.meta.glob("../../{bench,mcp,admin}/src/**/*.{ts,tsx}", {
        query: "?raw",
        import: "default",
        eager: true,
      }),
      ...import.meta.glob("../../../packages/*/src/**/*.ts", {
        query: "?raw",
        import: "default",
        eager: true,
      }),
    };
    const files = (pattern: RegExp) =>
      Object.entries(sources)
        .filter(([file, text]) => !file.endsWith(".d.ts") && pattern.test(text))
        .map(([file]) => file.replace(/^(\.\.\/)+/, ""))
        .sort();
    // Every place that calls through the gateway: a model by naming it, a web search with the
    // binding's own method (#418). A new one is listed here once it sends the header too.
    const naming = /\bgateway: \{|\.websearch\(/;
    expect(files(naming)).toEqual([
      "bench/src/runner.ts",
      "src/ai.ts",
      "src/integrations/models.ts",
    ]);
    for (const [file, text] of Object.entries(sources))
      if (naming.test(text) && !file.endsWith(".d.ts")) {
        const calls = text.split(naming).length - 1;
        const headers = text.split("...NO_TEXT_KEPT").length - 1;
        expect(headers, file).toBe(calls);
      }
    expect(files(/\bcreateAI\(\{/)).toEqual(["src/agent/metering.ts"]);
    expect(sources["../src/agent/metering.ts"]).toMatch(
      /createAI\(\{\s*binding: env\.AI,\s*id: env\.AI_GATEWAY_ID,\s*collectLog: false,\s*\}\)/,
    );
    expect(NO_TEXT_KEPT).toEqual({ "cf-aig-collect-log-payload": "false" });
  });

  it("the deployed configuration names a model and a price for every alias", () => {
    const config = workloadConfig(env);
    expect(config.decide.model).toBeTruthy();
    for (const chat of ["repair", "summarise", "relate", "agent"] as const)
      expect(config[chat]?.model, chat).toBeTruthy();
    expect(config.embed.dimensions).toBe(1024);
    for (const workload of WORKLOADS) expect(config.prices[workload], workload).toBeDefined();
  });

  it("the Librarian's harness knows every chat model the portal offers, and the current ones", async () => {
    // A name the harness does not know fails every run of the Librarian (#983, #989).
    const offered = catalogue.filter((m) => m.kind === "chat").map((m) => m.model);
    expect(offered.length).toBeGreaterThan(3);
    for (const name of [...offered, "anthropic/claude-sonnet-5.6", "anthropic/claude-opus-5.6"])
      expect([name, await agentKnows(env, name)]).toEqual([name, true]);
    expect(await agentKnows(env, "anthropic/claude-sonnet-99")).toBe(false);
  });
});
