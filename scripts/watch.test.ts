import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TROUBLES, WAITING } from "../packages/schema/src/keeper.ts";
import {
  type Alert,
  deploys,
  type GitHub,
  GRACE_MS,
  live,
  look,
  packages,
  secrets,
  settle,
} from "./watch.ts";

const now = async () => {};
/** Every address answers, but for those given. */
const web = (troubles: unknown, away: string[] = []) =>
  (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (away.some((host) => url.startsWith(`https://${host}/`))) throw new TypeError("no answer");
    return url.endsWith("/status") ? Response.json({ troubles }) : new Response("ok");
  }) as typeof fetch;

/** GitHub's issues, in memory, and what was written to them. */
function issues(...bodies: string[]) {
  const all = bodies.map((body, i) => ({ number: i + 1, body, title: "", state: "open" }));
  const writes: { method: string; body: Record<string, unknown> }[] = [];
  const github: GitHub = async (method, path, body) => {
    if (method === "GET") return structuredClone(all);
    writes.push({ method, body: body as Record<string, unknown> });
    if (path === "/issues") {
      const issue = body as { title: string; body: string; labels: string[] };
      expect(issue.labels).toEqual(["alert"]);
      all.push({ ...issue, number: all.length + 1, state: "open" });
      return {};
    }
    const found = all[Number(path.split("/")[2]) - 1];
    if (found) Object.assign(found, body);
    return {};
  };
  /** The writes GitHub sends e-mail for: an issue that is made, opened or closed, or a comment. */
  const loud = () => writes.filter(({ method, body }) => method === "POST" || "state" in body);
  return { all, writes, loud, github };
}

describe("looking at an environment", () => {
  it("finds nothing when all is well", async () => {
    expect(await look("production", web([]), now)).toEqual({ alerts: [], unknown: [] });
  });

  it("names what does not answer, and what the keeper finds", async () => {
    const { alerts } = await look(
      "staging",
      web([{ what: "backup" }, { what: "step", step: "retention" }], ["mcp.stage.inkandwit.app"]),
      now,
    );
    expect(alerts.map((a) => [a.key, a.title])).toEqual([
      ["staging/away/mcp", "Staging: The MCP Worker does not answer"],
      ["staging/trouble/backup", "Staging: There is no fresh backup"],
      ["staging/trouble/step/retention", "Staging: A scheduled step keeps failing (retention)"],
    ]);
  });

  it("says when Chrome's trial token ends soon, and not while the page is away", async () => {
    const head = Buffer.alloc(69);
    const json = Buffer.from(JSON.stringify({ expiry: 1_600_000_000 }));
    head.writeUInt32BE(json.length, 65);
    const token = Buffer.concat([head, json]).toString("base64");
    const well = web([]);
    const ended = (async (input: RequestInfo | URL) =>
      String(input).startsWith("https://members.")
        ? new Response(`<meta http-equiv="origin-trial" content="${token}">`)
        : well(input)) as typeof fetch;
    const { alerts, unknown } = await look("production", ended, now);
    expect(alerts.map((a) => a.key)).toEqual(["production/trial"]);
    expect(alerts[0]?.body).toContain("ended on 2020-09-13");
    expect(unknown).toEqual([]);
    const away = await look("production", web([], ["members.inkandwit.app"]), now);
    expect(away.alerts.map((a) => a.key)).toEqual(["production/away/members"]);
    expect(away.unknown).toEqual(["production/trial"]);
  });

  it("has words for everything the keeper can find", async () => {
    const all = TROUBLES.map((what) => ({ what }));
    expect((await look("production", web(all), now)).alerts).toHaveLength(TROUBLES.length);
  });

  it("says by its kind alone what waits for the admin, and on production only", async () => {
    const all = web(WAITING.map((what) => ({ what })));
    const { alerts } = await look("production", all, now);
    expect(alerts.map((a) => a.title)).toContain(
      "Production: A request about personal data waits for an answer",
    );
    expect(alerts).toHaveLength(WAITING.length);
    expect((await look("staging", all, now)).alerts).toEqual([]);
  });

  it("repeats nothing it does not know: the issues are public", async () => {
    const odd = [
      { what: "Ann's diary" },
      { what: "toString" },
      { what: "step", step: "Ann's diary @everyone" },
    ];
    const { alerts } = await look("production", web(odd), now);
    expect(alerts.map((a) => a.key)).toEqual(["production/trouble/step"]);
    expect(JSON.stringify(alerts)).not.toContain("Ann");
  });

  it("tries again before it says that something is away", async () => {
    let failures = 2;
    const steady = web([]);
    const flaky = (async (input: RequestInfo | URL) =>
      String(input).startsWith("https://api.") && failures-- > 0
        ? new Response("no", { status: 503 })
        : steady(input)) as typeof fetch;
    expect((await look("production", flaky, now)).alerts).toEqual([]);
  });

  it("takes a keeper that cannot tell for something wrong", async () => {
    const silent: typeof fetch = async (url) =>
      new Response("{}", { status: String(url).endsWith("/status") ? 503 : 200 });
    const { alerts, unknown } = await look("staging", silent, now);
    expect(alerts.map((a) => a.key)).toEqual(["staging/silent"]);
    expect(unknown).toEqual(["staging/trouble/"]);
  });

  it("knows what it could not ask", async () => {
    const { alerts, unknown } = await look("production", web([], ["keeper.inkandwit.app"]), now);
    expect(alerts.map((a) => a.key)).toEqual(["production/away/keeper"]);
    expect(unknown).toEqual(["production/trouble/"]);
  });
});

describe("the last deploy", () => {
  const PASSED = [
    { name: "staging / Deploy to staging", conclusion: "success" },
    { name: "production / Deploy to production", conclusion: "success" },
  ];
  const STORE = { name: "chrome-web-store / Publish the extension", conclusion: "failure" };
  const github =
    (conclusions: string[], jobs: { name: string; conclusion: string | null }[] = []): GitHub =>
    async (_method, path) =>
      path.includes("/jobs")
        ? { jobs }
        : {
            workflow_runs: conclusions.map((conclusion, id) => ({
              id,
              conclusion,
              html_url: "https://run",
            })),
          };

  it("counts when it ended by itself", async () => {
    expect(await deploys(github([]))).toEqual([]);
    expect(await deploys(github(["success", "failure"]))).toEqual([]);
    expect(await deploys(github(["cancelled", "failure", "success"]))).toMatchObject([
      { key: "deploy", body: expect.stringContaining("https://run") },
    ]);
  });

  it("went through when only the extension's way to the store failed, and says that (#1224)", async () => {
    expect(await deploys(github(["failure"], [...PASSED, STORE]))).toMatchObject([
      { key: "extension-store", body: expect.stringContaining("https://run") },
    ]);
    const stopped = { name: "production / Deploy to production", conclusion: "failure" };
    for (const jobs of [[stopped], [stopped, STORE], [{ ...stopped, conclusion: "timed_out" }]])
      expect(await deploys(github(["failure"], jobs))).toMatchObject([{ key: "deploy" }]);
  });

  it("knows the store's job by the name the deploy gives it", () => {
    const deploy = readFileSync(
      new URL("../.github/workflows/deploy.yml", import.meta.url),
      "utf8",
    );
    expect(deploy).toMatch(/^ {2}chrome-web-store:\n {4}needs: production$/m);
  });
});

describe("what is live", () => {
  const head = "a".repeat(40);
  const old = "b".repeat(40);
  const merged = new Date("2027-01-01T12:00:00Z");
  const later = new Date(merged.getTime() + GRACE_MS);
  const main =
    (...runs: { status: string; head_sha?: string }[]): GitHub =>
    async (_method, path) => {
      if (path.startsWith("/issues?")) return [];
      return path === "/commits/main"
        ? { sha: head, commit: { committer: { date: merged.toISOString() } } }
        : {
            workflow_runs: runs.map((run) => ({ head_sha: head, html_url: "https://run", ...run })),
          };
    };
  /** Every part on `head` but those whose address begins with one of these. */
  const parts = (...behind: string[]) =>
    (async (input: RequestInfo | URL) => {
      const url = String(input);
      const commit = behind.some((start) => url.startsWith(start)) ? old : head;
      return url.endsWith("/health")
        ? Response.json({ commit })
        : new Response(`<meta name="library-commit" content="${commit}">`);
    }) as typeof fetch;
  const ended = { status: "completed" };

  it("is main's newest commit when all is well", async () => {
    expect(await live(main(ended), parts(), now, later)).toEqual([]);
  });

  it("is named when it is an older one, also after a deploy that was cancelled", async () => {
    const alerts = await live(main(ended), parts("https://"), now, later);
    expect(alerts.map((a) => a.key)).toEqual(["production/behind", "staging/behind"]);
    expect(alerts[0]?.body).toContain("No part of it is. ");
    expect(alerts[0]?.body).toContain("https://run");
    const none = await live(main({ ...ended, head_sha: old }), parts("https://"), now, later);
    expect(none[0]?.body).toContain("No deploy of that commit was found.");
  });

  it("is named when its parts differ, the web app and the landing page too", async () => {
    const some = parts("https://api.inkandwit.app/", "https://members.inkandwit.app/");
    const alerts = await live(main(ended), some, now, later);
    expect(alerts.map((a) => a.key)).toEqual(["production/behind"]);
    expect(alerts[0]?.body).toContain("These are not: The API, The web app.");
  });

  it("says nothing while a deploy waits or runs, or right after a merge", async () => {
    for (const status of ["queued", "in_progress", "waiting"])
      expect(await live(main({ status }, ended), parts("https://"), now, later)).toEqual([]);
    const soon = new Date(later.getTime() - 1);
    expect(await live(main(ended), parts("https://"), now, soon)).toEqual([]);
  });

  it("says nothing while an issue holds the deploys after a rollback", async () => {
    const held: GitHub = async (method, path) =>
      path.startsWith("/issues?")
        ? [{ number: 7, html_url: "https://issue" }]
        : main(ended)(method, path);
    expect(await live(held, parts("https://"), now, later)).toEqual([]);
  });

  it("leaves a part that does not answer to the other check", async () => {
    const away: typeof fetch = async () => new Response("no", { status: 503 });
    expect(await live(main(ended), away, now, later)).toEqual([]);
  });
});

describe("the scan for secrets", () => {
  const workflow = (name: string) =>
    readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8");

  it("is an alert when it found something, and not known when it was not made", () => {
    expect(secrets("no")).toEqual({ alerts: [], unknown: [] });
    expect(secrets("yes").alerts).toMatchObject([{ key: "secrets" }]);
    for (const none of [undefined, ""])
      expect(secrets(none)).toEqual({ alerts: [], unknown: ["secrets"] });
  });

  it("reads every branch in the watch, with the gitleaks a pull request is read with", () => {
    const image = /gitleaks\/gitleaks:v[\d.]+/;
    const [scan, watch] = [workflow("secret-scan"), workflow("watch")];
    expect(watch.match(image)?.[0]).toBe(scan.match(image)?.[0]);
    expect(watch).toContain('--log-opts="--diff-merges=first-parent --all"');
    expect(watch).toContain("fetch-depth: 0");
  });
});

describe("the packages", () => {
  const advisory = (github_advisory_id: string, severity: string, module_name = "hono") => ({
    github_advisory_id,
    severity,
    module_name,
    overview: "words of the registry",
  });

  it("are an alert each when a known vulnerability is high or critical, in fixed words", () => {
    const { alerts, unknown } = packages(
      JSON.stringify({
        advisories: {
          1: advisory("GHSA-aaaa-bbbb-cccc", "high"),
          2: advisory("GHSA-aaaa-bbbb-dddd", "critical", "@scope/name"),
          3: advisory("GHSA-aaaa-bbbb-eeee", "moderate"),
          4: advisory("GHSA-aaaa-bbbb-ffff", "high", "a name <b>"),
          5: advisory("elsewhere", "high"),
        },
      }),
    );
    expect(unknown).toEqual([]);
    expect(alerts.map(({ key, title }) => `${key} ${title}`)).toEqual([
      "package/GHSA-aaaa-bbbb-cccc A package has a known vulnerability: hono",
      "package/GHSA-aaaa-bbbb-dddd A package has a known vulnerability: @scope/name",
      "package/unnamed A package has a known vulnerability",
    ]);
    expect(JSON.stringify(alerts)).not.toMatch(/words of the registry|<b>|elsewhere/);
  });

  it("are well when the audit finds nothing, and not known when it did not answer", () => {
    expect(packages('{"advisories":{}}')).toEqual({ alerts: [], unknown: [] });
    for (const answer of ["", "no json", '{"error":{"code":"down"}}'])
      expect(packages(answer)).toEqual({ alerts: [], unknown: ["package/"] });
  });
});

describe("the issue", () => {
  const alert = (key: string): Alert => ({ key, title: key, body: "It is wrong." });
  const quiet = () => {};
  const hour = (n: number) => new Date(Date.UTC(2026, 11, 22) + n * 3_600_000);

  it("is one for everything that is wrong, edited as that changes", async () => {
    const { all, writes, loud, github } = issues();
    await settle(github, [alert("production/away/api"), alert("deploy")], [], quiet, hour(0));
    await settle(github, [alert("production/away/api"), alert("deploy")], [], quiet, hour(1));
    // Nothing changed, so nothing was written.
    expect(writes).toHaveLength(1);
    await settle(github, [alert("deploy"), alert("staging/away/api")], [], quiet, hour(2));
    expect(all).toHaveLength(1);
    expect(all[0]?.body).not.toContain("production/away/api");
    expect(all[0]?.body).toContain("alert: deploy since 2026-12-22T00:00");
    expect(all[0]?.body).toContain("alert: staging/away/api since 2026-12-22T02:00");
    expect(loud()).toHaveLength(1);
  });

  it("makes no noise for a fault that comes and goes, and closes after a day of being well", async () => {
    const { all, loud, github } = issues();
    for (let n = 0; n < 48; n++)
      await settle(github, n % 2 ? [] : [alert("production/away/api")], [], quiet, hour(n));
    expect(all).toHaveLength(1);
    expect(loud()).toHaveLength(1);
    // The last hour of those was well, and so are the next.
    for (let n = 48; n < 71; n++) await settle(github, [], [], quiet, hour(n));
    expect(all[0]?.state).toBe("open");
    await settle(github, [], [], quiet, hour(71));
    expect(all[0]?.state).toBe("closed");
    await settle(github, [], [], quiet, hour(72));
    expect(loud()).toHaveLength(2);
    // The next time it is the same issue, and the time starts again.
    await settle(github, [alert("production/away/api")], [], quiet, hour(100));
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ state: "open", body: expect.stringContaining("2026-12-26T04") });
  });

  it("keeps what nothing could be found out about, and leaves what somebody wrote", async () => {
    const { all, github } = issues("Please look at this");
    const both = [alert("production/trouble/backup"), alert("staging/trouble/backup")];
    await settle(github, both, [], quiet, hour(0));
    await settle(github, [], ["production/trouble/"], quiet, hour(1));
    expect(all[1]?.body).toContain("production/trouble/backup");
    expect(all[1]?.body).not.toContain("staging/trouble/backup");
    expect(all[0]).toMatchObject({ body: "Please look at this", state: "open" });
  });
});
