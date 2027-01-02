/**
 * Waits for a bench run and prints its comparison as Markdown, for the "Bench run" GitHub
 * workflow's job summary (decision 337). Reads the bench's D1 through Wrangler, so it needs the
 * same Cloudflare credentials as the deploy, and the database ID written by scripts/provision.ts.
 *
 *   node scripts/report.ts <staging|production> <run id> [minutes to wait]
 *
 * Plain Node (type stripping): only erasable syntax, only Node's own modules and `compare.ts`.
 */
import { execFileSync } from "node:child_process";
import { against, compared, type JudgeCheck, judgeNote, type Scored } from "../src/compare.ts";

type Row = Record<string, string | number | null>;

const TERMINAL = new Set(["done", "budget", "stopped", "failed"]);

function query(environment: string, sql: string): Row[] {
  const out = execFileSync(
    "pnpm",
    [
      "exec",
      "wrangler",
      "d1",
      "execute",
      "DB",
      "--env",
      environment,
      "--remote",
      "--json",
      "--command",
      sql,
    ],
    // A row for each result of a run is more than the megabyte Node allows by default.
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 256 * 1024 * 1024 },
  );
  const parsed = JSON.parse(out.slice(out.indexOf("["))) as { results: Row[] }[];
  return parsed[0]?.results ?? [];
}

/**
 * The state of the run's Workflow instance (its id is the run id), for a run that has not written
 * its row: a run whose Workflow failed before that would otherwise be waited for until the time
 * runs out (issue #141). Null when Wrangler cannot say.
 */
function instance(
  environment: string,
  runId: string,
): { status: string; error: string | null } | null {
  try {
    const out = execFileSync(
      "pnpm",
      [
        "exec",
        "wrangler",
        "workflows",
        "instances",
        "describe",
        `library-bench-run-${environment}`,
        runId,
        "--json",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return instanceState(JSON.parse(out.slice(out.indexOf("{"))));
  } catch {
    return null;
  }
}

/** The status and error of a Workflow instance, from the API's answer, wrapped or not. */
export function instanceState(answer: unknown): { status: string; error: string | null } | null {
  const body = (answer as { result?: unknown })?.result ?? answer;
  const status = (body as { status?: unknown })?.status;
  if (typeof status !== "string") return null;
  const error = (body as { error?: { name?: unknown; message?: unknown } | null })?.error;
  const message = error
    ? [error.name, error.message].filter((part) => typeof part === "string" && part).join(": ")
    : "";
  return { status, error: message || null };
}

/** Instance states from which the run will never write its row. */
export const INSTANCE_ENDED = new Set(["errored", "terminated", "complete"]);

const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;
const eur = (micro: unknown) => `€${(Number(micro ?? 0) / 1e6).toFixed(4)}`;
const score = (value: unknown) =>
  value === null || value === undefined ? "–" : Number(value).toFixed(3);

/** As much of a run's plan as its report needs. */
interface PlanOf {
  workloads: Record<string, { key: string; baseline: boolean }[]>;
  datasets: Record<string, { version: string; prompt?: string } | undefined>;
  judged: boolean;
  judgeModel: string | null;
  judgeVersion?: string;
}

const time = (ms: number | null) => (ms === null ? "–" : `${(ms / 1000).toFixed(1)} s`);

/** The workloads a judge marks (`JUDGED` in `src/scoring.ts`, which Node cannot load as it is). */
export const MARKED = ["summarise", "describe", "agent"];

/** A run's comparison, from the row of each result and what its judge caught. */
export function report(run: Row, rows: Row[], checks: Row[] = []): string {
  const plan = JSON.parse(String(run.plan)) as PlanOf;
  const lines = [
    `## Bench run ${run.id}`,
    "",
    `State: **${run.status}** · ${run.cases_done} of ${run.cases_total} cases · spent ${eur(run.spent_micro_eur)} of ${eur(run.budget_micro_eur)}${run.note ? ` · ${run.note}` : ""}`,
  ];
  for (const [workload, candidates] of Object.entries(plan.workloads)) {
    const own = rows
      .filter((r) => r.workload === workload)
      .map(
        (r) =>
          ({
            modelKey: String(r.model_key),
            caseId: String(r.case_id),
            status: r.status,
            score: Number(r.score),
            checks: r.checks === null ? null : Number(r.checks),
            judged: Number(r.judged) === 1,
            costMicroEur: Number(r.cost),
            latencyMs: Number(r.latency),
          }) as Scored,
      );
    if (!own.length) continue;
    const kept = checks.find((k) => k.workload === workload);
    const check: JudgeCheck | null = kept
      ? {
          planted: Number(kept.planted),
          caught: Number(kept.caught),
          missed: JSON.parse(String(kept.missed)) as string[],
        }
      : null;
    const c = compared(
      own,
      candidates.map((x) => x.key),
      { asked: plan.judged && MARKED.includes(workload), check },
    );
    const baseline = candidates.find((x) => x.baseline)?.key ?? "";
    const { version, prompt } = plan.datasets[workload] ?? { version: "unknown" };
    const head = c.asked ? ["Judged", "Marked", "Checks"] : ["Score"];
    lines.push(
      "",
      `### ${workload}`,
      "",
      `Dataset ${version}${prompt ? `, prompt ${prompt}` : ""}.`,
    );
    if (c.asked && check)
      lines.push(`${plan.judgeModel} caught ${check.caught} of ${check.planted} planted faults.`);
    const note = judgeNote(c);
    if (note) lines.push(note);
    lines.push(
      "",
      `| Model | ${head.join(" | ")} | Against the one in use | Cases | Failed | Unavailable | Cost a case | Median time | Mean time |`,
      `|---|${head.map(() => "---:|").join("")}---|---:|---:|---:|---:|---:|---:|`,
    );
    for (const s of [...c.standings].sort((a, b) => (b.score ?? -1) - (a.score ?? -1))) {
      const marks = c.asked
        ? [score(s.judged), `${s.settled} of ${s.cases - s.unavailable}`, score(s.checks)]
        : [score(s.score)];
      const name = `${s.modelKey}${s.modelKey === baseline ? " (in use)" : ""}${s.best ? " (best)" : ""}`;
      lines.push(
        `| ${name} | ${marks.join(" | ")} | ${against(c, s.modelKey, baseline) ?? "–"} | ${s.cases} | ${s.failed} | ${s.unavailable} | ${s.cases ? eur(s.cost / s.cases) : "–"} | ${time(s.medianMs)} | ${time(s.meanMs)} |`,
      );
    }
    lines.push("", ...catalogueLines(run, workload, c.standings, { version, prompt }));
  }
  return lines.join("\n");
}

/** The level in a candidate's name (`nameOf` in `src/plan.ts`), as the catalogue keeps it. */
const levelOf = (modelKey: string) => {
  const level = /\((low|medium|high|xhigh|max)\)$/.exec(modelKey)?.[1];
  return level ? { effort: level } : {};
};

/** What each model's entry in `apps/api/config/models.json` would say of this run (#990). */
export function catalogueLines(
  run: Row,
  workload: string,
  standings: { modelKey: string; score: number | null; cases: number; failed: number }[],
  measured: { version: string; prompt?: string | undefined },
): string[] {
  const date = new Date(Number(run.created_at ?? 0)).toISOString().slice(0, 10);
  const scored = standings.filter((s) => s.score !== null && !s.modelKey.includes(" · "));
  if (run.status !== "done" || !scored.length) return [];
  return [
    "For the catalogue, under each model's `scores`:",
    "",
    "```json",
    ...scored.map(
      (s) =>
        `${s.modelKey}: "${workload}": ${JSON.stringify({
          score: Number((s.score ?? 0).toFixed(3)),
          cases: s.cases,
          failed: s.failed,
          run: String(run.id).slice(0, 8),
          date,
          version: measured.prompt ? `${measured.version}+${measured.prompt}` : measured.version,
          ...levelOf(s.modelKey),
        })}`,
    ),
    "```",
  ];
}

export interface WaitDeps {
  /** The run's row, or undefined while it has not been written. */
  read(): Row | undefined;
  /** The run's Workflow instance, or null when Wrangler cannot say. */
  describe(): { status: string; error: string | null } | null;
  now(): number;
  sleep(ms: number): Promise<void>;
  log(line: string): void;
}

/**
 * Waits until the run ends or the time is up, and returns its row (undefined if it never
 * appeared). Throws when the run's Workflow ended without writing the run (issue #141).
 */
export async function waitForRun(
  runId: string,
  until: number,
  deps: WaitDeps,
): Promise<Row | undefined> {
  let run: Row | undefined;
  for (let poll = 0; ; poll++) {
    run = deps.read();
    if (run && TERMINAL.has(String(run.status))) return run;
    // Each description spawns Wrangler and calls the API: ask every fourth poll (two minutes).
    if (!run && poll % 4 === 0) {
      const state = deps.describe();
      // Read the run again after the instance: a short run may have been written and finished
      // between the two reads, and only a run still missing then never started.
      if (state && INSTANCE_ENDED.has(state.status)) {
        run = deps.read();
        if (run && TERMINAL.has(String(run.status))) return run;
        if (!run)
          throw new Error(
            `no run ${runId}: its Workflow ended ${state.status} before the run started${state.error ? ` (${state.error})` : ""}`,
          );
      }
    }
    if (deps.now() > until) return run;
    deps.log(
      run
        ? `${run.status}: ${run.cases_done} of ${run.cases_total} cases`
        : "waiting for the run to start",
    );
    await deps.sleep(30_000);
  }
}

async function main() {
  const [environment, runId, minutes = "300"] = process.argv.slice(2);
  if (!environment || !runId) throw new Error("usage: report.ts <environment> <run id> [minutes]");
  const run = await waitForRun(runId, Date.now() + Number(minutes) * 60_000, {
    read: () =>
      query(
        environment,
        `SELECT runs.*, (SELECT COUNT(*) FROM results WHERE run_id = runs.id) AS cases_done FROM runs WHERE id = ${quote(runId)}`,
      )[0],
    describe: () => instance(environment, runId),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => console.error(line),
  });
  if (!run)
    throw new Error(`no run ${runId}: the Workflow refused it (see its instance in the dashboard)`);
  const rows = query(
    environment,
    `SELECT workload, model_key, case_id, status, score, json_extract(parts, '$.checks') AS checks,
       verdict IS NOT NULL AS judged, cost_micro_eur AS cost, latency_ms AS latency
     FROM results WHERE run_id = ${quote(runId)}`,
  );
  const plan = JSON.parse(String(run.plan)) as PlanOf;
  const checks =
    plan.judgeModel && plan.judgeVersion
      ? query(
          environment,
          `SELECT workload, planted, caught, missed FROM judge_checks
           WHERE judge_model = ${quote(plan.judgeModel)} AND version = ${quote(plan.judgeVersion)}`,
        )
      : [];
  console.log(report(run, rows, checks));
  if (!TERMINAL.has(String(run.status)))
    console.log("\nThe run is still going; open it on the bench.");
}

if (process.argv[1]?.endsWith("report.ts")) await main();
