/**
 * The bench's pages (docs/test-bench.md, "What the owner can do"; the "Model test bench design"
 * canvas, decision 330): server-rendered Hono JSX in the Riso design system, no client script.
 */
import type { WorkloadSetting } from "@library/ai";
import type { AiCatalogueModel } from "@library/schema";
import type { Child, FC } from "hono/jsx";
import type { BenchWorkload } from "./cases";
import { asksAsTheApp, type Candidate, versionNote } from "./plan";
import type { CaseResult, Run, RunStatus, Summary } from "./store";

export const eur = (micro: number) =>
  `€${(micro / 1e6).toFixed(micro > 0 && micro < 10_000 ? 4 : 2)}`;
export const score = (value: number | null | undefined) =>
  value === null || value === undefined ? "–" : value.toFixed(3);
const ms = (value: number | null) =>
  value === null
    ? "–"
    : value < 1000
      ? `${Math.round(value)} ms`
      : `${(value / 1000).toFixed(1)} s`;
const when = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ");

export const STATUS_TEXT: Record<RunStatus, string> = {
  queued: "Starting",
  running: "Running",
  stopping: "Stopping",
  stopped: "Stopped",
  budget: "Stopped at its budget",
  done: "Done",
  failed: "Failed",
};

export interface Chrome {
  environment: string;
  webOrigin: string;
  month: { spent: number; budget: number };
  current: "runs" | "new" | "workloads" | null;
}

export const Layout: FC<{ title: string; chrome: Chrome; refresh?: boolean; children?: Child }> = ({
  title,
  chrome,
  refresh,
  children,
}) => {
  const share = Math.min(
    100,
    Math.round((chrome.month.spent / Math.max(chrome.month.budget, 1)) * 100),
  );
  const nav = (href: string, label: string, key: Chrome["current"]) => (
    <a href={href} aria-current={chrome.current === key ? "page" : undefined}>
      {label}
    </a>
  );
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {refresh ? <meta http-equiv="refresh" content="5" /> : null}
        <title>{title} · Model test bench</title>
        <link rel="stylesheet" href="/bench.css" />
      </head>
      <body>
        <div class="shell">
          <nav class="side" aria-label="Bench">
            <div class="brand">Ink &amp; Wit</div>
            <div class="sub">Model test bench · {chrome.environment}</div>
            {nav("/", "Runs", "runs")}
            {nav("/runs/new", "New run", "new")}
            {nav("/workloads", "Workloads", "workloads")}
            <div class="month">
              This month
              <b>
                {eur(chrome.month.spent)} of {eur(chrome.month.budget)}
              </b>
              <div class="meter" role="img" aria-label={`${share}% of the month's budget spent`}>
                <span style={`width:${share}%`} />
              </div>
            </div>
            <a href={`${chrome.webOrigin}/admin`}>Back to the app's Admin</a>
            <form method="post" action="/sign-out">
              <button type="submit">Sign out</button>
            </form>
          </nav>
          <main>{children}</main>
        </div>
      </body>
    </html>
  );
};

const Status: FC<{ status: RunStatus }> = ({ status }) => (
  <span class={`chip ${status === "done" ? "ok" : status === "failed" ? "failed" : ""}`}>
    {STATUS_TEXT[status]}
  </span>
);

export const RunsPage: FC<{
  runs: Run[];
  defaults: { workload: string; model: string }[];
}> = ({ runs, defaults }) => (
  <>
    <header class="head">
      <div>
        <h1>Runs</h1>
        <p class="lede">Every model you try, on real material from the corpus. Newest first.</p>
      </div>
      <a class="button primary" href="/runs/new">
        New run
      </a>
    </header>
    <section aria-label="Models in use" class="grid">
      {defaults.map((d) => (
        <div class="card">
          <div class="muted">{d.workload}</div>
          <div>
            <b>{d.model}</b>
          </div>
        </div>
      ))}
    </section>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Started</th>
            <th>Workloads</th>
            <th>State</th>
            <th class="num">Cases</th>
            <th class="num">Spent</th>
          </tr>
        </thead>
        <tbody>
          {runs.length === 0 ? (
            <tr>
              <td colspan={5}>No runs yet. Start one to compare models.</td>
            </tr>
          ) : (
            runs.map((run) => (
              <tr>
                <td>
                  <a href={`/runs/${run.id}`}>{when(run.created_at)}</a>
                </td>
                <td>{Object.keys(run.plan.workloads).join(", ")}</td>
                <td>
                  <Status status={run.status} />
                </td>
                <td class="num">
                  {run.casesDone} of {run.cases_total}
                </td>
                <td class="num">
                  {eur(run.spent_micro_eur)} of {eur(run.budget_micro_eur)}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  </>
);

export interface WorkloadChoice {
  workload: BenchWorkload;
  cases: number;
  current: WorkloadSetting;
  catalogue: AiCatalogueModel[];
}

export interface NewRunForm {
  workloads: string[];
  models: Record<string, string[]>;
  typed: Record<string, string>;
  budgetEur: number;
  judged: boolean;
}

export const NewRunPage: FC<{
  choices: WorkloadChoice[];
  form: NewRunForm;
  errors: string[];
  estimate: { workload: string; candidates: number; cases: number; highest: number }[] | null;
  monthLeft: number;
}> = ({ choices, form, errors, estimate, monthLeft }) => (
  <>
    <header class="head">
      <div>
        <h1>New run</h1>
        <p class="lede">
          Pick workloads, then the models to try on each. The model each workload uses now is always
          included.
        </p>
      </div>
    </header>
    {errors.length ? (
      <div class="notice" role="alert">
        {errors.map((e) => (
          <p class="error">{e}</p>
        ))}
      </div>
    ) : null}
    {estimate ? (
      <div class="notice" aria-live="polite">
        <h2>Estimate</h2>
        <p class="muted">
          The most this run can cost, from each case's input and reply limit at list prices. It
          usually costs far less; it stops at its budget either way.
        </p>
        <table>
          <thead>
            <tr>
              <th>Workload</th>
              <th class="num">Models</th>
              <th class="num">Cases each</th>
              <th class="num">At most</th>
            </tr>
          </thead>
          <tbody>
            {estimate.map((e) => (
              <tr>
                <td>{e.workload}</td>
                <td class="num">{e.candidates}</td>
                <td class="num">{e.cases}</td>
                <td class="num">{eur(e.highest)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    ) : null}
    <form method="post" action="/runs" class="sides" style="grid-template-columns:1fr">
      {choices.map((choice) => (
        <fieldset>
          <legend>
            <label>
              <input
                type="checkbox"
                name="workload"
                value={choice.workload}
                checked={form.workloads.includes(choice.workload)}
              />{" "}
              {choice.workload} <span class="muted">· {choice.cases} cases</span>
            </label>
          </legend>
          <p class="muted">
            Now: <b>{choice.current.model}</b> <span class="chip baseline">baseline</span>
          </p>
          {choice.catalogue
            .filter((m) => m.model !== choice.current.model)
            .map((m) => (
              <label>
                <input
                  type="checkbox"
                  name={`model:${choice.workload}`}
                  value={m.model}
                  checked={(form.models[choice.workload] ?? []).includes(m.model)}
                />{" "}
                {m.label}{" "}
                <span class="muted">
                  ({m.model}, ${m.price.input} / ${m.price.output} per million)
                </span>
              </label>
            ))}
          <label>
            Other models the gateway knows, one per line: name, price in, price out (dollars per
            million)
            <textarea name={`typed:${choice.workload}`} placeholder="provider/model-name 0.5 3">
              {form.typed[choice.workload] ?? ""}
            </textarea>
          </label>
        </fieldset>
      ))}
      <fieldset>
        <legend>Budget</legend>
        <label>
          This run may spend up to (euros){" "}
          <input
            type="number"
            name="budget"
            min="0.01"
            step="0.01"
            value={form.budgetEur.toFixed(2)}
          />
        </label>
        <p class="muted">{eur(monthLeft)} is left of this month's budget.</p>
        <label>
          <input type="checkbox" name="judge" value="on" checked={form.judged} /> Let the judge mark
          summaries, descriptions and answers (its calls count in this run's spend)
        </label>
      </fieldset>
      <div style="display:flex;gap:12px;flex-wrap:wrap">
        <button type="submit" name="action" value="estimate">
          Estimate
        </button>
        <button type="submit" name="action" value="start" class="primary">
          Start run
        </button>
      </div>
    </form>
  </>
);

export const SummaryTable: FC<{
  runId: string;
  workload: string;
  candidates: Candidate[];
  rows: Summary[];
  total: number;
  canMakeDefault: boolean;
}> = ({ runId, workload, candidates, rows, total, canMakeDefault }) => {
  const scored = rows.filter((r) => r.score !== null);
  const best = scored.length ? Math.max(...scored.map((r) => r.score ?? 0)) : null;
  return (
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Model</th>
            <th class="num">Score</th>
            <th class="num">Cases</th>
            <th class="num">Failed</th>
            <th class="num">Unavailable</th>
            <th class="num">Cost</th>
            <th class="num">Per case</th>
            <th class="num">Mean time</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {candidates.map((candidate) => {
            const row = rows.find((r) => r.modelKey === candidate.key);
            const isBest = row && best !== null && row.score === best;
            return (
              <tr class={isBest ? "best" : ""}>
                <td>
                  {candidate.key}{" "}
                  {candidate.baseline ? <span class="chip baseline">in use</span> : null}
                </td>
                <td class="num">
                  <b>{score(row?.score)}</b>
                </td>
                <td class="num">
                  {row?.cases ?? 0} of {total}
                </td>
                <td class="num">{row?.failed ?? 0}</td>
                <td class="num">{row?.unavailable ?? 0}</td>
                <td class="num">{eur(row?.cost ?? 0)}</td>
                <td class="num">{row?.cases ? eur(Math.round(row.cost / row.cases)) : "–"}</td>
                <td class="num">{ms(row?.latency ?? null)}</td>
                <td>
                  {canMakeDefault &&
                  !candidate.baseline &&
                  row?.cases === total &&
                  rows.find((r) => r.modelKey === candidates.find((x) => x.baseline)?.key)
                    ?.cases === total ? (
                    <a
                      href={`/runs/${runId}/w/${workload}/default?key=${encodeURIComponent(candidate.key)}`}
                    >
                      Make default
                    </a>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export const RunPage: FC<{
  run: Run;
  summaries: Summary[];
  judgeModel: string | null;
}> = ({ run, summaries, judgeModel }) => {
  const active = run.status === "queued" || run.status === "running" || run.status === "stopping";
  const share = Math.round((run.casesDone / Math.max(run.cases_total, 1)) * 100);
  const finished = run.status === "done" || run.status === "budget" || run.status === "stopped";
  return (
    <>
      <header class="head">
        <div>
          <h1>Run</h1>
          <p class="lede">
            Started {when(run.created_at)} · <Status status={run.status} />
            {judgeModel ? ` · judged by ${judgeModel}` : " · no judge"}
          </p>
        </div>
        {active && run.status !== "stopping" ? (
          <form method="post" action={`/runs/${run.id}/stop`}>
            <button type="submit" class="danger">
              Stop
            </button>
          </form>
        ) : null}
      </header>
      <section class="card" aria-label="Progress">
        <p>
          <b>
            {run.casesDone} of {run.cases_total} cases
          </b>{" "}
          · spent {eur(run.spent_micro_eur)} of {eur(run.budget_micro_eur)}
        </p>
        <div
          class="progress"
          role="progressbar"
          aria-valuenow={share}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <span style={`width:${share}%`} />
        </div>
        {run.note ? <p class="muted">{run.note}</p> : null}
        {active ? (
          <p class="muted">This page refreshes every five seconds. The run goes on if you leave.</p>
        ) : null}
      </section>
      {(Object.entries(run.plan.workloads) as [BenchWorkload, Candidate[]][]).map(
        ([workload, candidates]) => (
          <section aria-label={workload}>
            <div class="head">
              <h2>{workload}</h2>
              <a href={`/runs/${run.id}/w/${workload}`}>Every case</a>
            </div>
            <SummaryTable
              runId={run.id}
              workload={workload}
              candidates={candidates}
              rows={summaries.filter((s) => s.workload === workload)}
              total={run.plan.datasets[workload]?.cases ?? 0}
              canMakeDefault={finished && asksAsTheApp(run.plan, workload)}
            />
          </section>
        ),
      )}
    </>
  );
};

export const ComparePage: FC<{
  run: Run;
  workload: BenchWorkload;
  candidates: Candidate[];
  results: CaseResult[];
  summaries: Summary[];
}> = ({ run, workload, candidates, results, summaries }) => {
  // Worst first: the cases with the lowest mean score across the models.
  const meanOf = (id: string) => {
    const scores = results
      .filter((r) => r.caseId === id && r.status !== "unavailable")
      .map((r) => r.score);
    return scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 1;
  };
  const caseIds = [...new Set(results.map((r) => r.caseId))].sort(
    (a, b) => meanOf(a) - meanOf(b) || a.localeCompare(b),
  );
  const finished = run.status === "done" || run.status === "budget" || run.status === "stopped";
  return (
    <>
      <header class="head">
        <div>
          <h1>{workload}</h1>
          <p class="lede">
            <a href={`/runs/${run.id}`}>Run of {when(run.created_at)}</a> · dataset{" "}
            {run.plan.datasets[workload]?.version}
          </p>
        </div>
      </header>
      <SummaryTable
        runId={run.id}
        workload={workload}
        candidates={candidates}
        rows={summaries.filter((s) => s.workload === workload)}
        total={run.plan.datasets[workload]?.cases ?? 0}
        canMakeDefault={finished && asksAsTheApp(run.plan, workload)}
      />
      <h2>Cases, worst first</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Case</th>
              {candidates.map((c) => (
                <th class="num">{c.key}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {caseIds.map((id) => (
              <tr>
                <td>
                  <a href={`/runs/${run.id}/w/${workload}/c/${encodeURIComponent(id)}`}>{id}</a>
                  {candidates.length > 1 &&
                  results.filter((x) => x.caseId === id).length === candidates.length &&
                  results
                    .filter((x) => x.caseId === id)
                    .every((x) => x.status === "failed" || x.score === 0) ? (
                    <span class="chip failed"> check the case</span>
                  ) : null}
                </td>
                {candidates.map((c) => {
                  const r = results.find((x) => x.caseId === id && x.modelKey === c.key);
                  return (
                    <td class="num" title={r?.note ?? ""}>
                      {r ? (r.status === "ok" ? score(r.score) : r.status) : "–"}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
};

export const CasePage: FC<{
  run: Run;
  workload: BenchWorkload;
  caseId: string;
  caseData: unknown;
  results: CaseResult[];
}> = ({ run, workload, caseId, caseData, results }) => (
  <>
    <header class="head">
      <div>
        <h1>{caseId}</h1>
        <p class="lede">
          <a href={`/runs/${run.id}/w/${workload}`}>{workload}</a> ·{" "}
          <a href={`/runs/${run.id}`}>run of {when(run.created_at)}</a>
        </p>
      </div>
    </header>
    <details class="card">
      <summary>The case</summary>
      <pre class="output">{JSON.stringify(caseData, null, 2).slice(0, 20_000)}</pre>
    </details>
    <div class="sides">
      {results.map((r) => (
        <section class="card" aria-label={r.modelKey}>
          <h3>{r.modelKey}</h3>
          <p>
            <span class={`chip ${r.status}`}>{r.status}</span> score <b>{score(r.score)}</b> ·{" "}
            {eur(r.costMicroEur)} · {ms(r.latencyMs)} · {r.inputTokens} in, {r.outputTokens} out
          </p>
          <p class="muted">
            {Object.entries(r.parts)
              .map(([k, v]) => `${k} ${v}`)
              .join(" · ")}
          </p>
          {r.note ? <p>{r.note}</p> : null}
          {r.verdict ? (
            <p class="muted">
              Judge:{" "}
              {Object.entries(r.verdict.marks)
                .map(([k, v]) => `${k} ${v}/4`)
                .join(", ")}
              . {r.verdict.reason}
            </p>
          ) : null}
          <pre class="output">{r.output}</pre>
        </section>
      ))}
    </div>
  </>
);

export const MakeDefaultPage: FC<{
  run: Run;
  workload: string;
  candidate: Candidate;
  current: WorkloadSetting;
  summary: Summary | undefined;
  error?: string;
}> = ({ run, workload, candidate, current, summary, error }) => (
  <>
    <header class="head">
      <div>
        <h1>Make default</h1>
        <p class="lede">
          The app's {workload} uses <b>{current.model}</b> now. From the next call it would use{" "}
          <b>{candidate.setting.model}</b>, scored {score(summary?.score)} on {summary?.cases ?? 0}{" "}
          cases in this run.
        </p>
      </div>
    </header>
    {error ? (
      <p class="error" role="alert">
        {error}
      </p>
    ) : null}
    <form method="post" action={`/runs/${run.id}/w/${workload}/default`} class="card">
      <input type="hidden" name="key" value={candidate.key} />
      <p>
        This writes the same setting the admin portal writes, and logs the change with this run.
      </p>
      <button type="submit" class="primary">
        Make {candidate.setting.model} the default
      </button>{" "}
      <a href={`/runs/${run.id}`}>Cancel</a>
    </form>
  </>
);

export const WorkloadsPage: FC<{
  rows: {
    runId: string;
    createdAt: number;
    workload: string;
    modelKey: string;
    score: number | null;
    cases: number;
    version: string;
  }[];
  workloads: { workload: string; version: string; cases: number; current: string }[];
}> = ({ rows, workloads }) => (
  <>
    <header class="head">
      <div>
        <h1>Workloads</h1>
        <p class="lede">
          Each workload's dataset, the model in use, and every model's score in each run. Scores
          compare only within the same dataset version (and judge).
        </p>
      </div>
    </header>
    {workloads.map((w) => (
      <section aria-label={w.workload}>
        <h2>{w.workload}</h2>
        <p class="muted">
          {w.cases} cases · dataset {w.version} · in use: {w.current}
        </p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Run</th>
                <th>Model</th>
                <th>Dataset</th>
                <th class="num">Score</th>
                <th class="num">Cases</th>
              </tr>
            </thead>
            <tbody>
              {rows
                .filter((r) => r.workload === w.workload)
                .map((r) => (
                  <tr>
                    <td>
                      <a href={`/runs/${r.runId}/w/${w.workload}`}>{when(r.createdAt)}</a>
                    </td>
                    <td>{r.modelKey}</td>
                    <td>
                      {r.version}
                      {versionNote(r.version, w.version, w.workload)}
                    </td>
                    <td class="num">{score(r.score)}</td>
                    <td class="num">{r.cases}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </section>
    ))}
  </>
);
