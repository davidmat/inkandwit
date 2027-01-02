import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WORKLOADS } from "@library/ai";
import { describe, expect, it } from "vitest";
import { asked, fingerprints } from "../../src/asked";

const here = dirname(fileURLToPath(import.meta.url));
const file = join(here, "..", "..", "..", "..", "packages", "ai", "src", "prompts.json");

/**
 * What each workload asks of a model (#1052). A changed prompt or limit makes every score
 * measured before it "older prompt", so the change is to be seen in the pull request:
 * `PROMPTS=write pnpm --filter @library/bench exec vitest run --config vitest.node.config.ts asked`.
 */
describe("the prompts' fingerprints", () => {
  it("are the ones in prompts.json (PROMPTS=write rewrites it)", async () => {
    const now = await fingerprints();
    if (process.env.PROMPTS === "write") writeFileSync(file, `${JSON.stringify(now, null, 2)}\n`);
    expect(now).toEqual(JSON.parse(readFileSync(file, "utf8")));
    expect(Object.keys(now).sort()).toEqual([...WORKLOADS].sort());
  });

  it("cover every call of a workload that makes several", async () => {
    const summary = JSON.stringify(await asked("summarise"));
    expect(await asked("summarise")).toHaveLength(2);
    expect(summary).toContain("keyPoints");
    expect(summary).toContain("whyItMatters");
    // The questions and the explanation of a link.
    expect(await asked("relate")).toHaveLength(2);
    // An item's questions and a pair's.
    expect(await asked("decide")).toHaveLength(2);
  });
});

describe("what the bench scores (#1054)", () => {
  it("is asked by functions the app uses too", () => {
    const root = join(here, "..", "..", "..", "..");
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? sources(join(dir, e.name))
          : /\.tsx?$/.test(e.name) && e.name !== "index.ts"
            ? [readFileSync(join(dir, e.name), "utf8")]
            : [],
      );
    const app = [
      ...sources(join(root, "apps", "api", "src")),
      ...sources(join(root, "packages", "ai", "src")),
    ];
    const scoring = readFileSync(join(here, "..", "..", "src", "scoring.ts"), "utf8");
    const list = /import \{([^}]+)\} from "@library\/ai";/.exec(scoring)?.[1] ?? "";
    const names = list
      .split(",")
      .map((n) => n.trim())
      .filter((n) => /^[a-z]/.test(n) && !n.startsWith("type "));
    expect(names.length).toBeGreaterThan(5);
    const unused = names.filter((name) => {
      const use = new RegExp(`\\b${name}\\b`, "g");
      const declared = new RegExp(`export (async )?(function|const|class) ${name}\\b`, "g");
      const count = (re: RegExp) => app.reduce((n, text) => n + (text.match(re)?.length ?? 0), 0);
      return count(use) <= count(declared);
    });
    expect(unused, "the bench scores what the app does not do").toEqual([]);
  });
});
