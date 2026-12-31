/**
 * What the Workers' own logs keep (decision 849). Cloudflare writes a line for each request a
 * Worker answers, with the address asked for, and a trace would add the address of every fetch
 * the Worker makes. A library's words must be in neither: search words and a file's name travel
 * after the `?` of an address, and the API fetches the pages its members save.
 */
import { readdirSync, readFileSync } from "node:fs";
import { parse } from "jsonc-parser";
import { describe, expect, it } from "vitest";

const APPS = new URL("../apps/", import.meta.url);

const configs = readdirSync(APPS)
  .map((app) => {
    try {
      return { app, text: readFileSync(new URL(`${app}/wrangler.jsonc`, APPS), "utf8") };
    } catch {
      return null;
    }
  })
  .filter((config) => config !== null)
  .map(({ app, text }) => ({ app, config: parse(text) as Record<string, unknown> }));

/** Every place a Worker's settings can be given: the top, and each environment. */
const places = ({ app, config }: (typeof configs)[number]) => [
  { where: app, settings: config },
  ...Object.entries((config.env ?? {}) as Record<string, Record<string, unknown>>).map(
    ([env, settings]) => ({ where: `${app} (${env})`, settings }),
  ),
];

describe("the Workers' logs", () => {
  it("finds every Worker of the repository", () => {
    expect(configs.map(({ app }) => app).sort()).toEqual([
      "admin",
      "api",
      "bench",
      "feeds",
      "keeper",
      "mcp",
      "shared",
      "site",
      "web",
    ]);
  });

  it("are not where an error is found: every Worker that runs code reports to the keeper", () => {
    for (const { app, config } of configs) {
      if (!config.main || app === "keeper") continue;
      for (const env of ["staging", "production"]) {
        const { tail_consumers } = (config.env as Record<string, Record<string, unknown>>)[
          env
        ] as Record<string, unknown>;
        expect(tail_consumers, `${app} (${env})`).toEqual([{ service: `library-keeper-${env}` }]);
      }
    }
  });

  it("are cleaned of a library's words before a line is written (decision 1271)", () => {
    for (const { app, config } of configs) {
      if (!config.main) continue;
      const main = readFileSync(new URL(`${app}/${config.main}`, APPS), "utf8");
      expect(main, app).toMatch(/^cleanLogs\(\);$/m);
    }
  });

  it("keep no query string and no trace, in any Worker and any environment", () => {
    const logged: string[] = [];
    for (const { where, settings } of configs.flatMap(places)) {
      const observability = settings.observability as
        | {
            enabled?: boolean;
            redact_query_string?: boolean;
            traces?: { enabled?: boolean };
            issues?: { enabled?: boolean };
          }
        | undefined;
      if (!observability) continue;
      logged.push(where);
      expect(observability.redact_query_string, where).toBe(true);
      expect(observability.traces?.enabled ?? false, where).toBe(false);
      // Errors that are alike are one issue (decision 1270).
      expect(observability.issues?.enabled, where).toBe(true);
    }
    // The seven Workers that run code say so once, at the top, and no environment says otherwise.
    // The web app and the landing page are files only: nothing of theirs is logged.
    expect(logged.sort()).toEqual(["admin", "api", "bench", "feeds", "keeper", "mcp", "shared"]);
  });
});
