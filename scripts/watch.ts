/**
 * The watch (docs/operations.md, "Alerts"; decision 1080): asks several times a day whether each part of
 * the app answers, whether the keeper finds something wrong, whether the last deploy went through,
 * whether what is live is what was merged last, whether a branch holds what looks like a key
 * (decision 1539), and whether a package the app runs on has a known vulnerability (decision 1600).
 * What is wrong stands in one issue with the label `alert`, always the same one: it is
 * opened when something goes wrong, edited while that changes, and closed after a day of being well.
 * GitHub sends e-mail for an issue that is opened or closed and none for an edit, and the owner
 * wants no e-mail alerts: a fault that comes and goes must not send one each time.
 *
 * The repository is public, so an issue is made of the fixed words below and of nothing an answer
 * says: a word it does not know is left out.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { KEEPER_LATE, KEEPER_WAITS, type Trouble, WAITING } from "../packages/schema/src/keeper.ts";
import { heldBy } from "./github.ts";
import { trialTrouble } from "./trial-token.ts";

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
    body: `Its last three runs failed or never ended, or ${KEEPER_LATE.stepTicks} ticks of the schedule brought no good run of it. The portal's Background jobs page has its last run.`,
  },
  backup: {
    title: "There is no fresh backup",
    body: `The newest good one is more than ${KEEPER_LATE.backup} hours old. The portal's Health page has the reason; the workflow "Back up or restore" makes one now.`,
  },
  "restore-test": {
    title: "The restore test did not pass",
    body: `No restore test has passed for ${KEEPER_LATE.restoreTest / 24} days. Until one does, the backups may be of no use. The portal's Health page has the reason; the workflow "Back up or restore" runs one now.`,
  },
  letters: {
    title: "Work was given up on",
    body: "Messages failed for a whole day and are no longer tried again. The portal's Health page counts them by kind, and sends them again once what was wrong is over.",
  },
  saves: {
    title: "Saves failed through a fault of ours",
    body: `At least one save failed for good in the last ${KEEPER_LATE.saves} hours, and not because of its page. The portal's Health page says at which stage; the API's log has the reason for seven days.`,
  },
  runs: {
    title: "The Librarian's runs keep failing",
    body: `${KEEPER_LATE.runs} runs or more of the Librarian or the Publicist failed in the last ${KEEPER_LATE.runsWithin} hours through a fault of ours: no answer in Chat, no pages written, or both. The portal's Health page says which kind of run and why. A model that was changed in the portal, or a provider that is down, are the first things to look at.`,
  },
  "made-feeds": {
    title: "A made feed has failed for a week",
    body: "A feed made from a page that has none brings its readers nothing new, and the app could not mend it. The portal's Feeds page says which and why; correct its recipe, pause it or delete it there.",
  },
  stores: {
    title: "Members' stores fail at their own work",
    body: `In the last ${KEEPER_LATE.stores} hours the scheduled work of members' stores failed again and again, or one of them stopped trying. Feeds, the Librarian and the housekeeping of those libraries stand still. The portal's Health page says at which part; the API's log has the reason for seven days.`,
  },
  errors: {
    title: "Many errors at once",
    body: `Nobody caught ${KEEPER_LATE.errors} errors or more within an hour, in the last ${KEEPER_LATE.errorsFor} hours. The portal's Health page says where they come from.`,
  },
  files: {
    title: "Files of a library were lost",
    body: `A nightly backup found files gone that a library still needs. Their copies are kept for ${KEEPER_LATE.files / 24} days from that night: stop what deletes them, then run the workflow "Back up or restore" with "files" (docs/backups.md, "Files").`,
  },
  "data-request": {
    title: "A request about personal data waits for an answer",
    body: `It is due within ${KEEPER_WAITS.dataRequest} days, or was due already. The portal's Data requests page has it.`,
  },
  "shared-page": {
    title: "A page shared to have a problem looked at waits to be opened",
    body: `Nobody opened it for ${KEEPER_WAITS.sharedPage} days. The portal's Reports page has it.`,
  },
  "invite-request": {
    title: "A request for an invitation waits for an answer",
    body: `It has waited for ${KEEPER_WAITS.inviteRequest} days. The portal's Requests page has it.`,
  },
};

export interface Alert {
  /** The same thing gone wrong has the same key; the issue carries it in a comment. */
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
  const unknown: string[] = [];
  await Promise.all(
    Object.entries(PARTS).map(async ([host, { name, path, means }]) => {
      const answer = await answers(at(host, path), fetchImpl, pause);
      if (host === "members") {
        // The web app's page carries the token that lets Chrome offer its tools (decision 1865).
        const page = await answer?.text().catch(() => null);
        const trouble = page ? trialTrouble(page) : null;
        if (!page) unknown.push(`${environment}/trial`);
        if (trouble)
          alerts.push({
            key: `${environment}/trial`,
            title: `${inWords(environment)}: Chrome's trial token needs renewing`,
            body: `${trouble} Without a good one the browser's own agent finds no tools in the web app. docs/cloud-setup.md, section 6, says how to get a new one and where it goes.`,
          });
      }
      if (answer) return;
      alerts.push({
        key: `${environment}/away/${host || "site"}`,
        title: `${inWords(environment)}: ${name} does not answer`,
        body: `${at(host, path)} did not answer well three times in a row. ${means}`,
      });
    }),
  );
  const status = await answers(at("keeper", "/status"), fetchImpl, pause);
  const told = (await status?.json().catch(() => null)) as { troubles?: Trouble[] } | null;
  if (!Array.isArray(told?.troubles)) {
    // Its host can answer while its database does not. Not knowing is no sign of being well.
    if (!alerts.some((alert) => alert.key === `${environment}/away/keeper`))
      alerts.push({
        key: `${environment}/silent`,
        title: `${inWords(environment)}: the keeper cannot say whether all is well`,
        body: `${at("keeper", "/status")} did not answer well three times in a row. ${PARTS.keeper?.means}`,
      });
    return { alerts, unknown: [...unknown, `${environment}/trouble/`] };
  }
  for (const { what, step } of told.troubles) {
    const words = Object.hasOwn(TROUBLE_WORDS, what) ? TROUBLE_WORDS[what] : undefined;
    if (!words) continue;
    // On staging nobody waits: what is asked there is a test.
    if (environment === "staging" && WAITING.includes(what)) continue;
    const named = what === "step" && /^[a-z][a-z-]{1,40}$/.test(step ?? "") ? step : undefined;
    alerts.push({
      key: `${environment}/trouble/${what}${named ? `/${named}` : ""}`,
      title: `${inWords(environment)}: ${words.title}${named ? ` (${named})` : ""}`,
      body: words.body,
    });
  }
  return { alerts, unknown };
}

export type GitHub = (method: string, path: string, body?: unknown) => Promise<unknown>;

/** The last job of a deploy (`.github/workflows/deploy.yml`), which runs once production is live. */
const STORE_JOB = "chrome-web-store";

/**
 * Whether the last deploy that ended went through. One whose only failure is the extension's way
 * to the store did, so that is said instead (#1224, decision 1527).
 */
export async function deploys(github: GitHub): Promise<Alert[]> {
  const { workflow_runs: runs } = (await github(
    "GET",
    "/actions/workflows/deploy.yml/runs?branch=main&status=completed&per_page=20",
  )) as { workflow_runs: { id: number; conclusion: string; html_url: string }[] };
  // One that was cancelled or skipped says nothing.
  const last = runs.find((run) => ["success", "failure", "timed_out"].includes(run.conclusion));
  if (!last || last.conclusion === "success") return [];
  const { jobs } = (await github("GET", `/actions/runs/${last.id}/jobs?per_page=100`)) as {
    jobs: { name: string; conclusion: string | null }[];
  };
  const failed = jobs.filter(
    ({ conclusion }) => !["success", "skipped"].includes(conclusion ?? ""),
  );
  if (failed.length && failed.every(({ name }) => name.split(" / ")[0] === STORE_JOB))
    return [
      {
        key: "extension-store",
        title: "The extension did not reach the Chrome Web Store",
        body: `What was merged is live, but the store was not given the newest extension, so it may serve an older one: ${last.html_url}. That job says what is missing (docs/chrome-web-store.md).`,
      },
    ];
  return [
    {
      key: "deploy",
      title: "The last deploy did not go through",
      body: `What was merged is not live, at least not everywhere: ${last.html_url}. A failure that names Cloudflare's API is often over by the time the newest deploy is run again. While an issue with the label \`deploys held\` is open, a deploy stops on purpose.`,
    },
  ];
}

/** How long a merge may be on its way before what is live has to be it. */
export const GRACE_MS = 30 * 60_000;

/** The commit a part says it runs: by its `/health`, or in the page it serves. */
async function commitOf(answer: Response, path: string): Promise<string | null> {
  if (path === "/health") {
    const told = (await answer.json().catch(() => null)) as { commit?: string } | null;
    return told?.commit ?? null;
  }
  const page = await answer.text().catch(() => "");
  return page.match(/<meta name="library-commit" content="([^"]*)"/)?.[1] ?? null;
}

/**
 * Whether what is live is `main`'s newest commit (#840). How the last deploy ended does not say:
 * one that was cancelled or cut at its time limit deploys nothing, and a rollback goes through.
 * While a deploy waits or runs, and for a while after a merge, there is nothing to say, and while
 * an issue holds the deploys (decision 1532) that issue says why what is live is older. A part
 * that does not answer is named by `look`, and not here.
 */
export async function live(
  github: GitHub,
  fetchImpl: typeof fetch = fetch,
  pause: () => Promise<unknown> = () => wait(20_000),
  at = new Date(),
): Promise<Alert[]> {
  const head = (await github("GET", "/commits/main")) as {
    sha: string;
    commit: { committer: { date: string } };
  };
  if (at.getTime() - Date.parse(head.commit.committer.date) < GRACE_MS) return [];
  const { workflow_runs: runs } = (await github(
    "GET",
    "/actions/workflows/deploy.yml/runs?branch=main&per_page=20",
  )) as { workflow_runs: { status: string; head_sha: string; html_url: string }[] };
  if (runs.some((run) => run.status !== "completed")) return [];
  if (await heldBy(github)) return [];
  const run = runs.find(({ head_sha }) => head_sha === head.sha);
  const alerts: Alert[] = [];
  for (const environment of ENVIRONMENTS) {
    const behind = await Promise.all(
      Object.entries(PARTS).map(async ([host, { name, path }]) => {
        const url = `https://${host ? `${host}.` : ""}${domain(environment)}${path}`;
        const answer = await answers(url, fetchImpl, pause);
        return answer && (await commitOf(answer, path)) !== head.sha ? name : null;
      }),
    );
    const names = behind.filter((name) => name !== null);
    if (!names.length) continue;
    const which =
      names.length === Object.keys(PARTS).length
        ? "No part of it is."
        : `These are not: ${names.join(", ")}.`;
    alerts.push({
      key: `${environment}/behind`,
      title: `${inWords(environment)} is not on main's newest commit`,
      body: `${which} A deploy that was cancelled or cut at its time limit, or a rollback, leaves it so. ${run ? `The deploy of that commit: ${run.html_url}.` : "No deploy of that commit was found."} Unless it was rolled back on purpose, start the workflow "Deploy" on main.`,
    });
  }
  return alerts;
}

/**
 * What the scan of every branch said, which the workflow runs before this: `yes` or `no`, and
 * nothing when it could not be made, which leaves what the issue says of it.
 */
export function secrets(found: string | undefined): { alerts: Alert[]; unknown: string[] } {
  if (found === "no") return { alerts: [], unknown: [] };
  if (found !== "yes") return { alerts: [], unknown: ["secrets"] };
  return {
    alerts: [
      {
        key: "secrets",
        title: "A branch holds something that looks like a key",
        body: "The newest run of the workflow Watch says in which file and commit. A real key is replaced where it was made, at once: removing it from the branch is not enough. A false alarm gets an allowance in `.gitleaks.toml`, or another word in its place and a branch without the old commit.",
      },
    ],
    unknown: [],
  };
}

/**
 * The packages a Worker may ship that have a known vulnerability, high or critical, from the answer
 * of `pnpm audit --prod --json`. An answer that is none leaves what the issue says of them.
 */
export function packages(audit: string): { alerts: Alert[]; unknown: string[] } {
  let told: { advisories?: Record<string, Record<string, unknown>> } | null = null;
  try {
    told = JSON.parse(audit);
  } catch {
    // The registry did not answer.
  }
  if (!told?.advisories) return { alerts: [], unknown: ["package/"] };
  const alerts = new Map<string, Alert>();
  for (const { github_advisory_id, module_name, severity } of Object.values(told.advisories)) {
    const id = String(github_advisory_id);
    const name = String(module_name);
    if (severity !== "high" && severity !== "critical") continue;
    // Names of the registry's own, and nothing else it says: one that is not such a name is told too,
    // without it.
    if (!/^GHSA(-[0-9a-z]{4}){3}$/.test(id) || !/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(name)) {
      alerts.set("unnamed", {
        key: "package/unnamed",
        title: "A package has a known vulnerability",
        body: "The registry named it in a form the Watch does not know. `pnpm audit --prod` says which package and version.",
      });
      continue;
    }
    alerts.set(id, {
      key: `package/${id}`,
      title: `A package has a known vulnerability: ${name}`,
      body: `https://github.com/advisories/${id} says which version has it put right. Take that version (\`pnpm update -r ${name}\`, or an override in pnpm-workspace.yaml when another package asks for the old one), or say in docs/decisions.md why it does not reach the app.`,
    });
  }
  return { alerts: [...alerts.values()], unknown: [] };
}

const LABEL = "alert";
/** The issue closes once all has been well for this long. */
export const WELL_FOR_MS = 24 * 60 * 60 * 1000;
const TITLE = "Alerts: what is wrong now";
const MARK = "<!-- the watch's issue -->";
const FOOTER =
  "---\n_Written by the Watch workflow, which edits this and closes it after a day of being well._";

/** One thing that is wrong, as it stands in the issue: its key and since when, then its words. */
const entry = ({ key, title, body }: Alert, since: string) =>
  `<!-- alert: ${key} since ${since} -->\n### ${title}\n\nSince ${since.slice(0, 16).replace("T", " ")} UTC. ${body}\n<!-- end -->`;
const ENTRY = /<!-- alert: (\S+) since (\S+) -->\n[\s\S]*?\n<!-- end -->/g;
const WELL = /<!-- well since (\S+) -->/;

/** Writes what is wrong into the one issue, and opens or closes it when that is due. */
export async function settle(
  github: GitHub,
  alerts: Alert[],
  unknown: string[],
  log: (line: string) => void,
  at = new Date(),
): Promise<void> {
  const now = at.toISOString();
  // The label is one only the repository's own people and workflows can give.
  const labelled = (await github(
    "GET",
    `/issues?state=all&labels=${LABEL}&sort=created&direction=asc&per_page=100`,
  )) as { number: number; state: string; body: string | null }[];
  // One somebody wrote by hand is theirs.
  const issue = labelled.find(({ body }) => body?.startsWith(MARK));
  const open = issue?.state === "open";
  // What a closed issue says is over.
  const before = open ? (issue?.body ?? "") : "";
  const old = new Map(
    [...before.matchAll(ENTRY)].map(([text, key, since]) => [key, { text, since }]),
  );
  const entries: string[] = [];
  for (const alert of alerts) {
    log(alert.title);
    entries.push(entry(alert, old.get(alert.key)?.since ?? now));
  }
  // What nothing could be found out about stays as it was.
  const wrong = new Set(alerts.map((alert) => alert.key));
  for (const [key, { text }] of old)
    if (key && !wrong.has(key) && unknown.some((start) => key.startsWith(start)))
      entries.push(text);

  if (entries.length) {
    const body = [MARK, ...entries, FOOTER].join("\n\n");
    if (!issue) await github("POST", "/issues", { title: TITLE, body, labels: [LABEL] });
    else if (!open) await github("PATCH", `/issues/${issue.number}`, { body, state: "open" });
    else if (body !== before) await github("PATCH", `/issues/${issue.number}`, { body });
    return;
  }
  if (!issue || !open) return;
  const since = before.match(WELL)?.[1];
  if (since && at.getTime() - Date.parse(since) >= WELL_FOR_MS) {
    await github("PATCH", `/issues/${issue.number}`, {
      state: "closed",
      state_reason: "completed",
    });
    log("Well for a day: the issue is closed");
  } else if (!since) {
    const body = [MARK, `<!-- well since ${now} -->`, "All is well again.", FOOTER].join("\n\n");
    await github("PATCH", `/issues/${issue.number}`, { body });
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
  const audit = () => {
    try {
      return readFileSync(process.env.AUDIT ?? "", "utf8");
    } catch {
      return "";
    }
  };
  const found = await Promise.all([
    secrets(process.env.SECRETS_FOUND),
    packages(audit()),
    ...ENVIRONMENTS.map((environment) => look(environment)),
    deploys(github).then((alerts) => ({ alerts, unknown: [] as string[] })),
    live(github).then((alerts) => ({ alerts, unknown: [] as string[] })),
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
