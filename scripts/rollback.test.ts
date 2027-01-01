import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { secretsFor } from "./api-secrets.ts";
import { type GitHub, heldBy } from "./github.ts";
import { live, type Version, WORKERS, type Worker } from "./live.ts";
import { refusal } from "./may-deploy.ts";
import type { Api } from "./provision.ts";
import { type Deps, rollBack } from "./rollback.ts";

const sha = (letter: string) => letter.repeat(40);
/** Three commits of main, oldest first. */
const [A, B, C] = [sha("a"), sha("b"), sha("c")];
const ORDER = [A, B, C];
const comesAfter = (older: string, newer: string) =>
  ORDER.includes(older) && ORDER.indexOf(older) <= ORDER.indexOf(newer);

/** Cloudflare, with the versions each Worker has had and what it runs. */
function cloudflare(deployed: string[], except: Partial<Record<Worker, string[]>> = {}) {
  const workers = new Map(
    WORKERS.map((worker) => {
      const commits = except[worker] ?? deployed;
      const versions: Version[] = commits.map((commit) => ({
        id: `${worker}-${commit[0]}`,
        annotations: { "workers/tag": commit },
      }));
      const deployments = versions
        .toReversed()
        .map(({ id }) => ({ id, message: undefined as string | undefined }));
      return [worker as string, { versions: versions.toReversed(), deployments }];
    }),
  );
  const made: string[] = [];
  /** A call that reaches Cloudflare and whose answer is then lost. */
  let lost = 0;
  const api: Api = async (method, path, body) => {
    const [, name = "", what = ""] =
      path.match(/^\/workers\/scripts\/library-(\w+)-\w+\/(.*)$/) ?? [];
    const worker = workers.get(name);
    if (!worker?.versions.length) return { status: 404, result: null };
    if (method === "POST") {
      const { versions, annotations } = body as {
        versions: { version_id: string }[];
        annotations: Record<string, string>;
      };
      const id = versions[0]?.version_id as string;
      worker.deployments.unshift({ id, message: annotations["workers/message"] });
      made.push(id);
      if (lost-- > 0) throw new Error("the answer was lost");
      return { status: 200, result: {} };
    }
    if (what === "deployments")
      return {
        status: 200,
        result: {
          deployments: worker.deployments.map(({ id, message }) => ({
            annotations: { "workers/message": message },
            versions: [{ version_id: id, percentage: 100 }],
          })),
        },
      };
    if (what.startsWith("versions?")) return { status: 200, result: { items: worker.versions } };
    return {
      status: 200,
      result: worker.versions.find(({ id }) => what === `versions/${id}`),
    };
  };
  const runs = () =>
    Object.fromEntries([...workers].map(([name, { deployments }]) => [name, deployments[0]?.id]));
  const lose = (times: number) => {
    lost = times;
  };
  return { api, made, runs, lose };
}

/** GitHub, with the runs of Deploy (newest first) and whether each put production live. */
function github(runs: [string, string][], { busy = 0, held = false } = {}) {
  const wrote: string[] = [];
  let underWay = busy;
  const issue = { number: 7, html_url: "https://github.test/issues/7" };
  const ask: GitHub = async (method, path, body) => {
    if (method === "POST")
      wrote.push(`${path} ${(body as { title?: string })?.title ?? ""}`.trim());
    if (path.startsWith("/issues?")) return held ? [issue] : [];
    if (path === "/issues") {
      held = true;
      return issue;
    }
    if (path.endsWith("/cancel")) {
      underWay = 0;
      return null;
    }
    if (path.includes("status=in_progress"))
      return { workflow_runs: underWay ? [{ id: 99, head_sha: C }] : [] };
    if (path.includes("/runs?"))
      return { workflow_runs: runs.map(([head_sha], id) => ({ id, head_sha })) };
    const id = Number(path.match(/runs\/(\d+)\/jobs/)?.[1]);
    if (id === 99)
      return { jobs: [{ name: "production / Deploy to production", status: "in_progress" }] };
    return {
      jobs: ["staging", "production"].map((environment) => ({
        name: `${environment} / Deploy to ${environment}`,
        status: "completed",
        conclusion: runs[id]?.[1],
      })),
    };
  };
  return { ask, wrote };
}

/** The addresses, which report the commit their Worker runs. */
const addresses = (runs: () => Record<string, string | undefined>) =>
  (async (input: string) => {
    const { hostname, pathname } = new URL(input);
    const name = { members: "web", inkandwit: "site", stage: "site" }[hostname.split(".")[0] ?? ""];
    const at = runs()[name ?? (hostname.split(".")[0] as string)] ?? "";
    const commit = ORDER.find((c) => c.startsWith(at.at(-1) as string));
    return pathname === "/health"
      ? Response.json({ commit })
      : new Response(`<meta name="library-commit" content="${commit}" />`);
  }) as typeof fetch;

const deps = (cf: ReturnType<typeof cloudflare>, gh: ReturnType<typeof github>): Deps => ({
  api: cf.api,
  github: gh.ask,
  fetch: addresses(cf.runs),
  pause: async () => {},
  log: () => {},
});
const all = (commit: string) =>
  Object.fromEntries(WORKERS.map((worker) => [worker, `${worker}-${commit[0]}`]));
const RUNS: [string, string][] = [
  [C, "success"],
  [B, "success"],
  [A, "success"],
];

describe("a rollback", () => {
  it("puts every Worker on the commit that was live before, and a second press changes nothing", async () => {
    const cf = cloudflare([A, B, C]);
    const gh = github(RUNS);
    const done = await rollBack(deps(cf, gh), "production", undefined, "broken");
    expect(done).toEqual({ commit: B, failed: [] });
    expect(cf.runs()).toEqual(all(B));
    expect(cf.made).toHaveLength(WORKERS.length);

    for (const asked of [undefined, B])
      expect((await rollBack(deps(cf, gh), "production", asked, "again")).commit).toBe(B);
    expect(cf.runs()).toEqual(all(B));
    expect(cf.made).toHaveLength(WORKERS.length);
  });

  it("goes back further when it is told the commit", async () => {
    const cf = cloudflare([A, B, C]);
    await rollBack(deps(cf, github(RUNS)), "production", A, "broken");
    expect(cf.runs()).toEqual(all(A));
  });

  it("brings the Workers together after a deploy that stopped halfway", async () => {
    const half = { keeper: [A, B, C], feeds: [A, B, C], shared: [A, B, C] };
    const cf = cloudflare([A, B], half);
    const runs: [string, string][] = [
      [C, "failure"],
      [B, "success"],
      [A, "success"],
    ];
    const done = await rollBack(deps(cf, github(runs)), "production", undefined, "half");
    expect(done).toEqual({ commit: B, failed: [] });
    expect(cf.runs()).toEqual(all(B));
    expect(cf.made.toSorted()).toEqual(["feeds-b", "keeper-b", "shared-b"]);
  });

  it("is not undone by asking again after a lost answer", async () => {
    const cf = cloudflare([A, B, C]);
    cf.lose(2);
    await rollBack(deps(cf, github(RUNS)), "production", undefined, "broken");
    expect(cf.runs()).toEqual(all(B));
  });

  it("puts the others back and fails when one has no version of the commit", async () => {
    const cf = cloudflare([A, B, C], { bench: [C] });
    const done = await rollBack(deps(cf, github(RUNS)), "production", undefined, "broken");
    expect(done).toEqual({ commit: B, failed: ["bench"] });
    expect(cf.runs()).toEqual({ ...all(B), bench: "bench-c" });
  });

  it("changes nothing when the API has none", async () => {
    const cf = cloudflare([A, B, C], { api: [C] });
    const gh = github(RUNS);
    await expect(rollBack(deps(cf, gh), "production", undefined, "broken")).rejects.toThrow(
      "no version",
    );
    expect(cf.made).toEqual([]);
    expect(gh.wrote).toEqual([]);
  });

  it("fails when an address goes on reporting another commit", async () => {
    const cf = cloudflare([A, B, C]);
    const stuck = { ...deps(cf, github(RUNS)), fetch: addresses(() => all(C)) };
    const { failed } = await rollBack(stuck, "production", undefined, "broken");
    expect(failed).toEqual(WORKERS.filter((worker) => worker !== "shared"));
  });

  it("of production holds the deploys and stops the one under way; of staging it waits its turn", async () => {
    const cf = cloudflare([A, B, C]);
    const gh = github(RUNS, { busy: 1 });
    await expect(rollBack(deps(cf, gh), "staging", undefined, "broken")).rejects.toThrow(
      "under way",
    );
    expect(cf.made).toEqual([]);
    await rollBack(deps(cf, gh), "production", undefined, "broken");
    expect(gh.wrote).toEqual([
      "/issues Deploys are held: production was rolled back",
      "/actions/runs/99/cancel",
    ]);
    expect(cf.runs()).toEqual(all(B));
  });
});

describe("whether a commit may be deployed", () => {
  const ask = (running: string[], commit: string, held = false) =>
    refusal(
      { api: cloudflare(running).api, github: github([], { held }).ask, comesAfter },
      "production",
      commit,
    );

  it("lets a newer commit and the same one through, and a first deploy", async () => {
    expect(await ask([A, B], C)).toBeNull();
    expect(await ask([A, B], B)).toBeNull();
    expect(await ask([], A)).toBeNull();
  });

  it("refuses an older commit, and one beside a commit it does not know", async () => {
    expect(await ask([A, B], A)).toMatch(/Run the newest deploy again/);
    expect(await ask([sha("d")], C)).toMatch(/Run the newest deploy again/);
  });

  it("refuses when only one Worker is newer", async () => {
    const { api } = cloudflare([A, B], { keeper: [A, B, C] });
    const why = await refusal({ api, github: github([]).ask, comesAfter }, "production", B);
    expect(why).toContain("(keeper)");
  });

  it("refuses everything while the deploys are held, and says where it says why", async () => {
    expect(await ask([A, B], C, true)).toContain("https://github.test/issues/7");
  });

  it("is held by an issue, never by a pull request with the label", async () => {
    const pull = { number: 8, html_url: "https://github.test/pull/8", pull_request: {} };
    const issue = { number: 7, html_url: "https://github.test/issues/7" };
    expect(await heldBy(async () => [pull])).toBeNull();
    expect(await heldBy(async () => [pull, issue])).toEqual(issue);
  });
});

it("a version without a tag says its commit by its variable", async () => {
  const api: Api = async (_method, path) => ({
    status: 200,
    result: path.endsWith("/deployments")
      ? { deployments: [{ versions: [{ version_id: "v", percentage: 100 }] }] }
      : { id: "v", resources: { bindings: [{ type: "plain_text", name: "COMMIT", text: A }] } },
  });
  expect((await live(api, "api", "staging"))?.commit).toBe(A);
});

describe("the API's secrets", () => {
  const names = (status: number, have: string[]) => {
    const asked: string[] = [];
    const api: Api = async (method, path) => {
      asked.push(`${method} ${path}`);
      return { status, result: status === 404 ? null : have.map((name) => ({ name })) };
    };
    return { api, asked };
  };
  const made = { VAPID_KEY: async () => "key" };

  it("go in with the first version of a Worker that is not there yet", async () => {
    const values = { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s", OTHER: "x" };
    expect(await secretsFor(names(404, []).api, "/s", () => {}, values, made)).toEqual({
      VAPID_KEY: "key",
      GOOGLE_CLIENT_ID: "id",
      GOOGLE_CLIENT_SECRET: "s",
    });
  });

  it("leave one that is not set in GitHub as it is, and never replace the key for pushes", async () => {
    const { api, asked } = names(200, ["VAPID_KEY", "X_API_BEARER_TOKEN"]);
    const values = { X_API_BEARER_TOKEN: "", APPLE_PUSH_KEY: undefined };
    expect(await secretsFor(api, "/s", () => {}, values, made)).toEqual({});
    // Nothing is written to the Worker that is live.
    expect(asked).toEqual(["GET /s/secrets"]);
  });

  it("have a key the API can sign pushes with", async () => {
    const { VAPID_KEY } = await secretsFor(names(404, []).api, "/s", () => {}, {});
    expect(JSON.parse(VAPID_KEY as string)).toMatchObject({ kty: "EC", crv: "P-256" });
  });
});

describe("the deploy's workflow", () => {
  const WORKFLOWS = new URL("../.github/workflows/", import.meta.url);
  const deploy = readFileSync(new URL("deploy-environment.yml", WORKFLOWS), "utf8");

  it("gives every version its commit, for every Worker", () => {
    const deploys = deploy.split("\n").filter((line) => /exec wrangler deploy\b/.test(line));
    expect(deploys).toHaveLength(WORKERS.length);
    for (const line of deploys) expect(line).toContain('--tag "$COMMIT"');
  });

  it("asks whether it may before it changes anything", () => {
    const asks = deploy.indexOf("scripts/may-deploy.ts");
    expect(asks).toBeGreaterThan(0);
    expect(asks).toBeLessThan(deploy.indexOf("scripts/provision.ts"));
    expect(asks).toBeLessThan(deploy.indexOf("migrations apply"));
  });

  it("is the only one that deploys a Worker", () => {
    for (const file of readdirSync(WORKFLOWS))
      if (file !== "deploy-environment.yml")
        expect(readFileSync(new URL(file, WORKFLOWS), "utf8"), file).not.toMatch(
          /wrangler (deploy|rollback)\b/,
        );
  });
});
