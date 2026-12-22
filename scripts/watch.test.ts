import { describe, expect, it } from "vitest";
import { TROUBLES } from "../packages/schema/src/keeper.ts";
import { type Alert, deploys, type GitHub, look, settle } from "./watch.ts";

const now = async () => {};
/** Every address answers, but for those given. */
const web = (troubles: unknown, away: string[] = []) =>
  (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (away.some((host) => url.startsWith(`https://${host}/`))) throw new TypeError("no answer");
    return url.endsWith("/status") ? Response.json({ troubles }) : new Response("ok");
  }) as typeof fetch;

/** GitHub's issues, in memory. */
function issues(...bodies: string[]) {
  const all = bodies.map((body, i) => ({ number: i + 1, body, title: "", state: "open" }));
  const calls: string[] = [];
  const github: GitHub = async (method, path, body) => {
    calls.push(`${method} ${path}`);
    if (method === "GET") return all.filter((issue) => issue.state === "open");
    if (path === "/issues") {
      const issue = body as { title: string; body: string; labels: string[] };
      expect(issue.labels).toEqual(["alert"]);
      all.push({ ...issue, number: all.length + 1, state: "open" });
      return {};
    }
    const issue = all[Number(path.split("/")[2]) - 1];
    if (method === "PATCH" && issue) issue.state = (body as { state: string }).state;
    return {};
  };
  return { all, calls, github };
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

  it("has words for everything the keeper can find", async () => {
    const all = TROUBLES.map((what) => ({ what }));
    expect((await look("production", web(all), now)).alerts).toHaveLength(TROUBLES.length);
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

  it("knows what it could not ask", async () => {
    const { alerts, unknown } = await look("production", web([], ["keeper.inkandwit.app"]), now);
    expect(alerts.map((a) => a.key)).toEqual(["production/away/keeper"]);
    expect(unknown).toEqual(["production/trouble/"]);
  });
});

describe("the last deploy", () => {
  const runs =
    (...conclusions: string[]): GitHub =>
    async () => ({
      workflow_runs: conclusions.map((conclusion) => ({ conclusion, html_url: "https://run" })),
    });

  it("counts when it ended by itself", async () => {
    expect(await deploys(runs())).toEqual([]);
    expect(await deploys(runs("success", "failure"))).toEqual([]);
    expect(await deploys(runs("cancelled", "failure", "success"))).toMatchObject([
      { key: "deploy", body: expect.stringContaining("https://run") },
    ]);
  });
});

describe("the issues", () => {
  const alert = (key: string): Alert => ({ key, title: key, body: "It is wrong." });
  const quiet = () => {};

  it("are opened once, stay while it is wrong, and close when it is well", async () => {
    const { all, github } = issues();
    await settle(github, [alert("production/away/api"), alert("deploy")], [], quiet);
    await settle(github, [alert("production/away/api"), alert("deploy")], [], quiet);
    expect(all.map((i) => [i.title, i.state])).toEqual([
      ["production/away/api", "open"],
      ["deploy", "open"],
    ]);
    await settle(github, [alert("deploy")], [], quiet);
    expect(all.map((i) => i.state)).toEqual(["closed", "open"]);
    // The next time is another issue.
    await settle(github, [alert("production/away/api"), alert("deploy")], [], quiet);
    expect(all.map((i) => i.state)).toEqual(["closed", "open", "open"]);
  });

  it("stay as they are when nothing could be found out, or when somebody wrote them", async () => {
    const { all, github } = issues(
      "<!-- alert: production/trouble/backup -->\nIt is wrong.",
      "<!-- alert: staging/trouble/backup -->\nIt is wrong.",
      "Please look at this",
    );
    await settle(github, [], ["production/trouble/"], quiet);
    expect(all.map((i) => i.state)).toEqual(["open", "closed", "open"]);
  });
});
