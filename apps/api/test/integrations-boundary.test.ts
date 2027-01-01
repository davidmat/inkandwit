/**
 * The integrations gateway's boundary (milestone 19, criterion 16; decision 844): X, web search,
 * page rendering and transcripts are reached only through `apps/api/src/integrations/`, where a
 * call asks the service's switch and is recorded. Code elsewhere that calls one of them fails
 * here, so a new caller goes through the gateway, or is named below with its reason.
 *
 * A source check, like `queries.test.ts`: it reads what the files say. What a call through the
 * gateway does is `integrations.test.ts`.
 */
import { INTEGRATIONS } from "@library/schema";
import { describe, expect, it } from "vitest";

/** Every source of the Workers, the apps and the packages, by its path from the repository. */
const SOURCES: Record<string, string> = Object.fromEntries(
  Object.entries({
    // The migrations as text (`schema.gen.ts`) are no source of the app.
    ...import.meta.glob(["../src/**/*.ts", "!../src/store/schema.gen.ts"], {
      query: "?raw",
      import: "default",
      eager: true,
    }),
    ...import.meta.glob("../../{admin,bench,mcp,web,extension}/src/**/*.{ts,tsx}", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
    ...import.meta.glob("../../../packages/*/src/**/*.{ts,tsx}", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  })
    .map(([path, text]): [string, string] => [
      path.startsWith("../src/")
        ? `apps/api/src/${path.slice("../src/".length)}`
        : path.startsWith("../../../")
          ? path.slice("../../../".length)
          : `apps/${path.slice("../../".length)}`,
      text,
    ])
    .filter(([path]) => !/\.test\.tsx?$|\.d\.ts$/.test(path)),
);

const GATEWAY = "apps/api/src/integrations/";

/** The files outside the gateway whose text matches, without the ones named as allowed. */
function outside(pattern: RegExp, allowed: readonly string[] = []): string[] {
  return Object.entries(SOURCES)
    .filter(([path, text]) => !path.startsWith(GATEWAY) && pattern.test(text))
    .map(([path]) => path)
    .filter((path) => !allowed.includes(path))
    .sort();
}

/** The files inside the gateway whose text matches. */
const inside = (pattern: RegExp): string[] =>
  Object.entries(SOURCES)
    .filter(([path, text]) => path.startsWith(GATEWAY) && pattern.test(text))
    .map(([path]) => path.slice(GATEWAY.length))
    .sort();

/**
 * The model test bench is the one caller outside (decision 844). It is its own Worker with its
 * own binding and no database, an admin starts each run by hand, and what it measures is a model
 * or a provider, not a member's library: it is how a provider that fails is compared with
 * another, so the switch that stops the app's calls must not stop it.
 */
const BENCH = {
  websearch: ["apps/bench/src/runner.ts"],
  models: ["apps/bench/src/candidate.ts", "apps/bench/src/execute.ts", "apps/bench/src/run.ts"],
  /** Its runner, and the voice that reads a transcription case aloud. */
  binding: ["apps/bench/src/media.ts", "apps/bench/src/runner.ts"],
} as const;

describe("the integrations gateway's boundary", () => {
  it("reads the sources of every app and package", () => {
    const roots = new Set(
      Object.keys(SOURCES).map((path) => path.split("/").slice(0, 2).join("/")),
    );
    expect([...roots].sort()).toEqual(
      expect.arrayContaining([
        "apps/admin",
        "apps/api",
        "apps/bench",
        "apps/extension",
        "apps/mcp",
        "apps/web",
        "packages/ai",
        "packages/schema",
        "packages/sources",
      ]),
    );
    expect(Object.keys(SOURCES).length).toBeGreaterThan(200);
    expect(inside(/./)).toEqual(
      expect.arrayContaining(["gateway.ts", "index.ts", "models.ts", "rendering.ts", "x-api.ts"]),
    );
  });

  it("X is called only from the gateway", () => {
    // X's address, its client, and the token the client is made with.
    expect(outside(/\bapi\.(x|twitter)\.com\b/)).toEqual([]);
    expect(outside(/\bnew XApi\(/)).toEqual([]);
    expect(outside(/\.X_API_BEARER_TOKEN\b/)).toEqual([]);
    // In the gateway, the Worker's client is made in one place, which records each request.
    expect(inside(/\bnew XApi\(/)).toEqual(["x-api.ts"]);
    const made = /export function xApiFor\([\s\S]*?\n}/.exec(SOURCES[`${GATEWAY}x-api.ts`] ?? "");
    expect(made?.[0]).toMatch(/new XApi\(/);
    expect(made?.[0]).toMatch(/recordCall\(env\.DB, "x"/);
  });

  it("a page is rendered in a browser only from the gateway", () => {
    // The binding, its call, and a browser driven from a Worker by a library.
    const browser = /\bBROWSER\s*(\.|\[)|\bquickAction\b|@cloudflare\/(puppeteer|playwright)/;
    expect(outside(browser)).toEqual([]);
    expect(inside(/\bBROWSER\s*\./)).toEqual(["rendering.ts"]);
    expect(SOURCES[`${GATEWAY}rendering.ts`]).toMatch(/through\(\s*env\.DB,\s*"rendering"/);
  });

  it("Apple's podcast directory is asked only from the gateway (decision 852)", () => {
    expect(outside(/itunes\.apple\.com\/lookup/)).toEqual([]);
    expect(inside(/itunes\.apple\.com\/lookup/)).toEqual(["podcasts.ts"]);
    expect(SOURCES[`${GATEWAY}podcasts.ts`]).toMatch(/recordCall\(db, "podcasts"/);
  });

  it("Bluesky and the Mastodon servers are asked only from the gateway (decision 1639)", () => {
    const posts = /public\.api\.bsky\.app|\/api\/v1\/statuses/;
    expect(outside(posts)).toEqual([]);
    expect(inside(posts)).toEqual(["posts.ts"]);
    expect(SOURCES[`${GATEWAY}posts.ts`]).toMatch(/recordCall\(db, "posts"/);
  });

  it("the web is searched only from the gateway", () => {
    const search = /\bAI\s*\.\s*websearch\b|\.websearch\s*\(/;
    expect(outside(search, BENCH.websearch)).toEqual([]);
    expect(inside(search)).toEqual(["models.ts"]);
    // The exception is still what it was named for: a list that outlives its file hides nothing,
    // but says something untrue.
    for (const path of BENCH.websearch) expect(SOURCES[path], path).toMatch(search);
  });

  it("a model is reached only through the gateway's runner, which holds the services' switches", () => {
    // A `Models` is what calls a model that searches, transcribes or watches. In the API it is
    // made in one place, around the gateway's runner.
    expect(outside(/\bnew Models\(/, BENCH.models)).toEqual(["apps/api/src/ai.ts"]);
    for (const path of BENCH.models) expect(SOURCES[path], path).toMatch(/\bnew Models\(/);
    const ai = SOURCES["apps/api/src/ai.ts"] ?? "";
    expect(ai.match(/\bnew Models\(/g)).toHaveLength(1);
    expect(ai).toMatch(/new Models\(config, serviceRunner\(env, runner\), ledger\)/);
    // Nothing but that place and the gateway holds the AI binding (the Librarian's own model
    // is reached by its session's adapter, which calls no service of the registry).
    expect(outside(/\bAI\s*\.\s*run\s*\(/, BENCH.binding)).toEqual(["apps/api/src/ai.ts"]);
    for (const path of BENCH.binding) expect(SOURCES[path], path).toMatch(/\bAI\s*\.\s*run\s*\(/);
    // The runner sends each workload that is a service through that service.
    const models = SOURCES[`${GATEWAY}models.ts`] ?? "";
    const map = /SERVICE_OF[^=]*=\s*{([^}]*)}/.exec(models)?.[1] ?? "";
    expect([...map.matchAll(/(\w+):\s*"(\w+)"/g)].map((m) => [m[1], m[2]])).toEqual([
      ["websearch", "websearch"],
      ["transcribe", "transcripts"],
      ["watch", "transcripts"],
    ]);
    expect(models).toMatch(/through\(\s*env\.DB,\s*service\b/);
  });

  it("every service of the registry is called through the gateway, under its own name", () => {
    const text = inside(/./)
      .map((file) => SOURCES[`${GATEWAY}${file}`])
      .join("\n");
    const called = (id: string) =>
      new RegExp(`(through|recordCall)\\(\\s*(env\\.)?(DB|db),\\s*"${id}"`).test(text) ||
      new RegExp(`\\w+:\\s*"${id}"`).test(/SERVICE_OF[^=]*=\s*{([^}]*)}/.exec(text)?.[1] ?? "");
    for (const id of INTEGRATIONS) expect(called(id), id).toBe(true);
  });

  it("only the gateway writes a service's state and switch", () => {
    // The list of what is kept, and for how long, names every table (milestone 20), and so does
    // the list of where each table lives (decision 1004). Neither reads or writes one.
    expect(
      outside(/\bintegration_state\b/, [
        "apps/api/src/retention.ts",
        "packages/schema/src/table-places.ts",
      ]),
    ).toEqual([]);
    // The switch's row of `portal_settings` is named by `switchKey` alone.
    expect(
      outside(/integration\.(\$\{|x\b|websearch\b|rendering\b|transcripts\b|podcasts\b|posts\b)/),
    ).toEqual([]);
  });
});
