/**
 * The watch (docs/operations.md, "Alerts"; decision 1080): asks every hour whether each part of
 * the app answers, whether the keeper finds something wrong, and whether the last deploy went
 * through. Each thing that is wrong has one open issue with the label `alert`, which this closes
 * once the thing is well again.
 *
 * The repository is public, so an issue is made of the fixed words below and of nothing an answer
 * says: a word it does not know is left out.
 */
import { appendFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { KEEPER_LATE, type Trouble } from "../packages/schema/src/keeper.ts";

const domain = (environment: Environment) =>
  environment === "production" ? "inkandwit.app" : "stage.inkandwit.app";
export type Environment = "staging" | "production";
const ENVIRONMENTS: Environment[] = ["production", "staging"];

/** What is asked, and what it means to a member when it does not answer. */
const PARTS: Record<string, { name: string; path: string; means: string }> = {
  api: { name: "The API", path: "/health", means: "Nobody can use the app, and nothing is saved." },
  members: { name: "The web app", path: "/", means: "The app does not open." },
  mcp: { name: "The MCP Worker", path: "/health", means: "Assistants cannot reach a library." },
  admin: { name: "The admin portal", path: "/health", means: "The portal does not open." },
  feeds: {
    name: "The feeds Worker",
    path: "/health",
    means: "Feeds made from pages are not served.",
  },
  bench: { name: "The model test bench", path: "/health", means: "Models cannot be compared." },
  keeper: {
    name: "The keeper",
    path: "/health",
    means: "Errors are not counted, and backups may not be made.",
  },
  "": { name: "The landing page", path: "/", means: "inkandwit.app shows nothing." },
};

/** What the keeper finds, in words. */
const TROUBLE_WORDS: Record<Trouble["what"], { title: string; body: string }> = {
  database: {
    title: "The library's database does not answer",
    body: "The keeper could not read it. When it is gone, docs/backups.md has the way back.",
  },
  schedule: {
    title: "The schedule stands still",
    body: `No scheduled step of the API has started for ${KEEPER_LATE.schedule * 60} minutes; they run every 15.`,
  },
  step: {
    title: "A scheduled step keeps failing",
    body: "Its last three runs failed. The portal's Background jobs page has the reason.",
  },
  backup: {
    title: "There is no fresh backup",
    body: `The newest good one is more than ${KEEPER_LATE.backup} hours old. The portal's Health page has the reason; the workflow "Back up or restore" makes one now.`,
  },
  "restore-test": {
    title: "The restore test did not pass",
    body: `No restore test has passed for ${KEEPER_LATE.restoreTest / 24} days. Until one does, the backups may be of no use. The portal's Health page has the reason; the workflow "Back up or restore" runs one now.`,
  },
  errors: {
    title: "Many errors at once",
    body: `Nobody caught ${KEEPER_LATE.errors} errors or more within an hour. The portal's Health page says where they come from.`,
  },
};

export interface Alert {
  /** The same thing gone wrong has the same key; an issue carries it in a comment. */
  key: string;
  title: string;
  body: string;
}

const inWords = (environment: Environment) =>
  environment === "production" ? "Production" : "Staging";

/** Whether an address answers well; asked again a few times, since a deploy makes a short gap. */
async function answers(
  url: string,
  fetchImpl: typeof fetch,
  pause: () => Promise<unknown>,
): Promise<Response | null> {
  for (let attempt = 1; ; attempt++) {
    try {
      const answer = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
      if (answer.ok) return answer;
    } catch {
      // No answer at all: the same as a bad one.
    }
    if (attempt === 3) return null;
    await pause();
  }
}

/**
 * What is wrong in one environment, and the start of the keys nothing could be found out about:
 * their issues are left as they are.
 */
export async function look(
  environment: Environment,
  fetchImpl: typeof fetch = fetch,
  pause: () => Promise<unknown> = () => wait(20_000),
): Promise<{ alerts: Alert[]; unknown: string[] }> {
  const at = (host: string, path: string) =>
    `https://${host ? `${host}.` : ""}${domain(environment)}${path}`;
  const alerts: Alert[] = [];
  await Promise.all(
    Object.entries(PARTS).map(async ([host, { name, path, means }]) => {
      if (await answers(at(host, path), fetchImpl, pause)) return;
      alerts.push({
        key: `${environment}/away/${host || "site"}`,
        title: `${inWords(environment)}: ${name} does not answer`,
        body: `${at(host, path)} did not answer well three times in a row. ${means}`,
      });
    }),
  );
  const status = await answers(at("keeper", "/status"), fetchImpl, pause);
  const told = (await status?.json().catch(() => null)) as { troubles?: Trouble[] } | null;
  if (!Array.isArray(told?.troubles)) return { alerts, unknown: [`${environment}/trouble/`] };
  for (const { what, step } of told.troubles) {
    const words = Object.hasOwn(TROUBLE_WORDS, what) ? TROUBLE_WORDS[what] : undefined;
    if (!words) continue;
    const named = what === "step" && /^[a-z][a-z-]{1,40}$/.test(step ?? "") ? step : undefined;
    alerts.push({
      key: `${environment}/trouble/${what}${named ? `/${named}` : ""}`,
      title: `${inWords(environment)}: ${words.title}${named ? ` (${named})` : ""}`,
      body: words.body,
    });
  }
  return { alerts, unknown: [] };
}

export type GitHub = (method: string, path: string, body?: unknown) => Promise<unknown>;

/** Whether the last deploy that ended went through. */
export async function deploys(github: GitHub): Promise<Alert[]> {
  const { workflow_runs: runs } = (await github(
    "GET",
    "/actions/workflows/deploy.yml/runs?branch=main&status=completed&per_page=20",
  )) as { workflow_runs: { conclusion: string; html_url: string }[] };
  // One that was cancelled or skipped says nothing.
  const last = runs.find((run) => ["success", "failure", "timed_out"].includes(run.conclusion));
  if (!last || last.conclusion === "success") return [];
  return [
    {
      key: "deploy",
      title: "The last deploy did not go through",
      body: `What was merged is not live, at least not everywhere: ${last.html_url}. A failure that names Cloudflare's API is often over by the time the failed job is run again.`,
    },
  ];
}

const LABEL = "alert";
const FOOTER = "\n\n---\n_Written by the Watch workflow, which closes this once it is well again._";
const mark = (key: string) => `<!-- alert: ${key} -->`;

/** Opens an issue for what is newly wrong and closes those of what is well. */
export async function settle(
  github: GitHub,
  alerts: Alert[],
  unknown: string[],
  log: (line: string) => void,
): Promise<void> {
  // The label is one only the repository's own people and workflows can give.
  const open = (await github("GET", `/issues?state=open&labels=${LABEL}&per_page=100`)) as {
    number: number;
    body: string | null;
  }[];
  const keyOf = (body: string | null) => body?.match(/^<!-- alert: (\S+) -->/)?.[1];
  const there = new Set(open.map((issue) => keyOf(issue.body)));
  for (const { key, title, body } of alerts) {
    log(`${title}${there.has(key) ? " (has an issue)" : ""}`);
    if (there.has(key)) continue;
    await github("POST", "/issues", {
      title,
      body: `${mark(key)}\n${body}${FOOTER}`,
      labels: [LABEL],
    });
  }
  const wrong = new Set(alerts.map((alert) => alert.key));
  for (const { number, body } of open) {
    const key = keyOf(body);
    // One somebody wrote by hand is theirs to close.
    if (!key || wrong.has(key) || unknown.some((start) => key.startsWith(start))) continue;
    await github("POST", `/issues/${number}/comments`, { body: "This is well again." });
    await github("PATCH", `/issues/${number}`, { state: "closed", state_reason: "completed" });
    log(`#${number} is well again (${key})`);
  }
}

async function main() {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_STEP_SUMMARY } = process.env;
  if (!GITHUB_TOKEN || !GITHUB_REPOSITORY) throw new Error("This runs in GitHub Actions");
  const github: GitHub = async (method, path, body) => {
    const answer = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!answer.ok) throw new Error(`GitHub answered ${answer.status} to ${method} ${path}`);
    return answer.json();
  };
  const lines: string[] = [];
  const log = (line: string) => {
    console.log(line);
    lines.push(`- ${line}`);
  };
  const found = await Promise.all([
    ...ENVIRONMENTS.map((environment) => look(environment)),
    deploys(github).then((alerts) => ({ alerts, unknown: [] as string[] })),
  ]);
  const alerts = found.flatMap((f) => f.alerts);
  await settle(
    github,
    alerts,
    found.flatMap((f) => f.unknown),
    log,
  );
  if (!alerts.length) log("All is well.");
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
}

if (import.meta.main) await main();
