import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  compare,
  left,
  look,
  markOf,
  OF_AN_ENVIRONMENT,
  PERMISSIONS,
  tokenLink,
} from "./cloudflare-token.ts";

const ACCOUNT = "/client/v4/accounts/acc";

/** Cloudflare, for a token that may do everything but what `refused` names. */
function cloudflare({ refused = [] as string[], person = false, status = "active" } = {}) {
  const asked: string[] = [];
  const answer = (code: number, result: unknown) =>
    new Response(JSON.stringify({ success: code === 200, result }), { status: code });
  const stand = (async (address: string, init?: RequestInit) => {
    expect(init?.method ?? "GET").toBe("GET");
    const { pathname } = new URL(address);
    asked.push(pathname);
    if (refused.some((path) => pathname.endsWith(path))) return answer(403, null);
    if (pathname === `${ACCOUNT}/tokens/verify`)
      return person ? answer(401, null) : answer(200, { id: "token-1", status });
    if (pathname === "/client/v4/user/tokens/verify")
      return person ? answer(200, { id: "token-2", status }) : answer(401, null);
    if (pathname === `${ACCOUNT}/workers/domains`) return answer(200, [{ zone_id: "zone" }]);
    return answer(200, []);
  }) as typeof fetch;
  return { stand, asked };
}

describe("a look at a token", () => {
  it("only reads, and gives a mark that is not the token's id", async () => {
    const { stand, asked } = cloudflare();
    expect(await look("secret", "acc", stand)).toEqual({ mark: markOf("token-1"), missing: [] });
    expect(markOf("token-1")).not.toContain("token-1");
    expect(asked).toContain("/client/v4/zones/zone/workers/routes");
  });

  it("knows a token that belongs to a person", async () => {
    const { stand } = cloudflare({ person: true });
    expect((await look("secret", "acc", stand)).mark).toBe(markOf("token-2"));
  });

  it("names each permission that is missing", async () => {
    for (const { name, read } of PERMISSIONS) {
      const path = read ? (read.split("?")[0] as string) : "/zones/zone/workers/routes";
      const { stand } = cloudflare({ refused: [path] });
      expect((await look("secret", "acc", stand)).missing).toEqual([name]);
    }
  });

  it("refuses one that is no longer active, and blames no token for an outage", async () => {
    await expect(look("secret", "acc", cloudflare({ status: "expired" }).stand)).rejects.toThrow(
      "no longer active",
    );
    const down = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    await expect(look("secret", "acc", down)).rejects.toThrow("try again later");
  });
});

describe("the comparison", () => {
  it("is content only with two tokens and none for the repository", () => {
    expect(compare({ repository: "", staging: "a", production: "b" })).toEqual([]);
    expect(compare({ repository: "", staging: "a", production: "a" })).toHaveLength(1);
    expect(compare({ repository: "c", staging: "a", production: "b" })).toHaveLength(1);
    expect(compare({ repository: "", staging: "a", production: "" })).toEqual([
      "production has no token that works",
    ]);
    expect(compare({ repository: "c", staging: "a", production: "c" })).toEqual([
      "production uses the repository's token",
      "the repository still has a token of its own: delete that secret",
    ]);
  });
});

/** Jobs that are given a secret without an environment, each on purpose. */
const WITHOUT = [
  "cloudflare-tokens.yml repository", // asks what the repository itself still has
  "claude-code-review.yml review", // runs on the branch of every pull request
];

/** What is wrong with where a workflow has its secrets. Whether one is set at all is no secret. */
function misplaced(file: string, text: string): string[] {
  const start = text.search(/^jobs:$/m);
  const secret = (part: string) => /\bsecrets\.\w+\b(?! != '')/.test(part);
  const wrong = secret(text.slice(0, start)) ? [`${file}: a secret for every job`] : [];
  for (const job of text
    .slice(start)
    .split(/^(?= {2}[\w-]+:$)/m)
    .slice(1)) {
    if (!secret(job)) continue;
    const name = `${file} ${job.slice(0, job.indexOf(":")).trim()}`;
    if (!/^ {4}environment:/m.test(job) && !WITHOUT.includes(name))
      wrong.push(`${name}: names no environment`);
    const [head = "", ...steps] = job.split(/^(?= {6}- )/m);
    if (secret(head)) wrong.push(`${name}: a secret for the whole job`);
    // The team's id is no secret: the web app is built with it and publishes it for its links.
    for (const step of steps.map((text) => text.replace("secrets.APPLE_TEAM_ID", "")))
      if (secret(step) && /pnpm install|vite build|playwright install|build\.ts/.test(step))
        wrong.push(`${name}: a secret where packages' own code runs`);
  }
  return wrong;
}

/** The inputs of a run by hand that take any text. */
function freeTexts(text: string): string[] {
  const [, asked = ""] = /^ {2}workflow_dispatch:\n((?: {4}.*\n|\n)*)/m.exec(text) ?? [];
  return asked
    .split(/^(?= {6}[\w-]+:$)/m)
    .slice(1)
    .filter((input) => !/^ {8}type: (choice|boolean|environment|number)$/m.test(input))
    .map((input) => input.slice(0, input.indexOf(":")).trim());
}

describe("the repository", () => {
  const WORKFLOWS = new URL("../.github/workflows/", import.meta.url);
  const workflows = readdirSync(WORKFLOWS).map((file) => {
    const text = readFileSync(new URL(file, WORKFLOWS), "utf8");
    return { file, text };
  });

  it("gives a secret only to a job that names its environment, in the step that uses it", () => {
    const found = workflows.flatMap(({ file, text }) => misplaced(file, text));
    expect(found).toEqual([]);
    expect(workflows.filter(({ text }) => text.includes("secrets.")).length).toBeGreaterThan(7);
  });

  it("sees a secret that is out of place", () => {
    const job = (lines: string) => `on: push\njobs:\n  one:\n    runs-on: x\n${lines}`;
    const step = `    steps:\n      - run: node a.ts\n        env:\n          A: \${{ secrets.A }}\n`;
    const named = "    environment: staging\n";
    expect(misplaced("a.yml", job(named + step))).toEqual([]);
    expect(misplaced("a.yml", job(step))).toEqual(["a.yml one: names no environment"]);
    expect(
      misplaced("a.yml", job(`${named}    env:\n      A: \${{ secrets.A }}\n    steps: []\n`)),
    ).toEqual(["a.yml one: a secret for the whole job"]);
    expect(misplaced("a.yml", `env:\n  A: \${{ secrets.A }}\n${job(named)}`)).toEqual([
      "a.yml: a secret for every job",
    ]);
    expect(
      misplaced("a.yml", job(named + step.replace("node a.ts", "pnpm install --frozen-lockfile"))),
    ).toEqual(["a.yml one: a secret where packages' own code runs"]);
  });

  it("asks the repository for every secret that belongs to an environment, by name", () => {
    const { text = "" } = workflows.find(({ file }) => file === "cloudflare-tokens.yml") ?? {};
    for (const name of OF_AN_ENVIRONMENT)
      expect(text).toContain(`\${{ secrets.${name} != '' && '${name}' || '' }}`);
    const used = new Set(
      workflows.flatMap(({ text }) => [...text.matchAll(/secrets\.([A-Z_]+)/g)].map(([, n]) => n)),
    );
    // The Cloudflare token has a look of its own; the account's id opens nothing; the review runs on
    // the branch of every pull request, so its token can be no environment's.
    for (const name of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "CLAUDE_CODE_OAUTH_TOKEN"])
      used.delete(name);
    expect([...used].sort()).toEqual([...OF_AN_ENVIRONMENT].sort());
    expect(left(" GOOGLE_CLIENT_ID   APP_STORE_KEY ")).toEqual([
      "GOOGLE_CLIENT_ID",
      "APP_STORE_KEY",
    ]);
    expect(left("  ")).toEqual([]);
  });

  it("takes no words that could name an account as what a run is given", () => {
    // Everybody can read what a run was started with (decision 1535). A new free text goes here with
    // what it holds, once it is sure that nobody would type a member's name or address into it.
    const FREE: Record<string, string> = {
      "apple.yml test": "a test's name",
      "backups.yml backup": "a backup's name",
      "backups.yml confirm": "fixed words, and the last four characters of an id",
      "bench-run.yml request": "models and a budget",
      "bench-run.yml wait": "minutes",
      "create-first-invite.yml ending": "the last four characters of an id",
      "create-first-invite.yml token_hash": "a hash",
      "move-libraries.yml confirm": "fixed words",
      "rollback.yml commit": "a commit",
      "rollback.yml reason": "why, and its description says that it is public",
    };
    const free = workflows.flatMap(({ file, text }) => freeTexts(text).map((n) => `${file} ${n}`));
    expect(free.sort()).toEqual(Object.keys(FREE).sort());
  });

  it("documents the same links and permissions as the code", () => {
    const page = readFileSync(new URL("../docs/security.md", import.meta.url), "utf8");
    for (const environment of ["staging", "production"])
      expect(page).toContain(`(${tokenLink(environment)})`);
    for (const { name } of PERMISSIONS) expect(page).toContain(name);
  });
});
