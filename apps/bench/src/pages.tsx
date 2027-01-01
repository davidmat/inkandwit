/**
 * The bench's pages (docs/test-bench.md, "What the owner can do"; the "Model test bench design"
 * canvas, decision 330): server-rendered Hono JSX in the Riso design system, no client script.
 */
import type { WorkloadSetting } from "@library/ai";
import { AI_EFFORTS, type AiCatalogueModel, aiTakesEffort } from "@library/schema";
import type { Child, FC } from "hono/jsx";
import type { BenchWorkload } from "./cases";
import {
  against,
  type Compared,
  type Cutoff,
  type Difference,
  inWords,
  judgeNote,
  type KindShare,
} from "./compare";
import { type Candidate, fallbackFor } from "./plan";
import type { CaseResult, Run, RunStatus } from "./store";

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
  /** Workloads to try through the app's cascade as well (`relate`). */
  cascade: string[];
}

/** The levels a model can also be tried at, each a model of its own in the run. */
const Levels: FC<{ workload: string; model: string; picked: string[] }> = ({
  workload,
  model,
  picked,
}) =>
  aiTakesEffort(model) ? (
    <span class="levels">
      {" "}
      also at{" "}
      {AI_EFFORTS.map((level) => (
        <label>
          <input
            type="checkbox"
            name={`model:${workload}`}
            value={`${model} effort=${level}`}
            checked={picked.includes(`${model} effort=${level}`)}
          />{" "}
          {level}
        </label>
      ))}
    </span>
  ) : null;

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
            <Levels
              workload={choice.workload}
              model={choice.current.model}
              picked={form.models[choice.workload] ?? []}
            />
          </p>
          {choice.catalogue
            .filter((m) => m.model !== choice.current.model)
            .map((m) => (
              <p class="pick">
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
                <Levels
                  workload={choice.workload}
                  model={m.model}
                  picked={form.models[choice.workload] ?? []}
                />
              </p>
            ))}
          <label>
            Other models the gateway knows, one per line: name, price in, price out (dollars per
            million)
            {choice.current.kind === "chat"
              ? ", then effort=low if it is to think less"
              : choice.current.kind === "embedding"
                ? ", then as-query to tell it which texts are searches"
                : ""}
            <textarea name={`typed:${choice.workload}`} placeholder="provider/model-name 0.5 3">
              {form.typed[choice.workload] ?? ""}
            </textarea>
          </label>
          {choice.workload === "relate" ? (
            <label>
              <input
                type="checkbox"
                name="cascade"
                value={choice.workload}
                checked={form.cascade.includes(choice.workload)}
              />{" "}
              Try each through the app's cascade too: the decision model first, the model for what
              it is not sure of
            </label>
          ) : null}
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

/** What a workload adds to its table: a cut-off for each embedding model, shares by question. */
export interface Extras {
  cutoffs?: Map<string, Cutoff | null>;
  kinds?: Map<string, KindShare[]>;
}

const cutoffWords = (c: Cutoff) =>
  `${c.minSimilarity.toFixed(2)}: ${c.under} of ${c.relevant} right passages fall under it, and a wrong one reaches it in ${c.over} of ${c.others} queries`;

const MoreAbout: FC<{ extras: Extras | undefined }> = ({ extras }) => (
  <>
    {extras?.cutoffs?.size ? (
      <div class="card">
        <h3>The least similarity a match should need</h3>
        <p class="muted">
          From each model's own results: it keeps the right passages of 95 in 100 queries.
        </p>
        <ul>
          {[...extras.cutoffs].map(([key, cutoff]) => (
            <li>
              {key}: {cutoff ? cutoffWords(cutoff) : "no results to tell it from"}
            </li>
          ))}
        </ul>
      </div>
    ) : null}
    {extras?.kinds?.size ? (
      <div class="table-wrap">
        <table>
          <caption>
            By kind of question: how many answers the app would take as they are, and how many of
            those are right. It asks the generative model about the rest.
          </caption>
          <thead>
            <tr>
              <th>Model</th>
              <th>Question</th>
              <th class="num">Asked</th>
              <th class="num">Taken</th>
              <th class="num">Right of those</th>
            </tr>
          </thead>
          <tbody>
            {[...extras.kinds].flatMap(([key, kinds]) =>
              kinds.map((k) => (
                <tr>
                  <td>{key}</td>
                  <td>{k.kind}</td>
                  <td class="num">{k.asked}</td>
                  <td class="num">{Math.round((100 * k.sure) / Math.max(1, k.asked))}%</td>
                  <td class="num">{k.sure ? `${Math.round((100 * k.right) / k.sure)}%` : "–"}</td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
    ) : null}
  </>
);

export const SummaryTable: FC<{
  runId: string;
  workload: string;
  candidates: Candidate[];
  compared: Compared;
  total: number;
  canMakeDefault: boolean;
  extras?: Extras | undefined;
}> = ({ runId, workload, candidates, compared, total, canMakeDefault, extras }) => {
  const baseline = candidates.find((c) => c.baseline)?.key;
  const of = (key: string | undefined) => compared.standings.find((s) => s.modelKey === key);
  const note = judgeNote(compared);
  return (
    <>
      {note && compared.rows.length ? <p class="notice">{note}</p> : null}
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Model</th>
              {compared.asked ? (
                <>
                  <th class="num">Judged</th>
                  <th class="num">Checks</th>
                </>
              ) : (
                <th class="num">Score</th>
              )}
              <th>Against the one in use</th>
              <th class="num">Cases</th>
              <th class="num">Failed</th>
              <th class="num">Unavailable</th>
              <th class="num">Cost</th>
              <th class="num">Per case</th>
              <th class="num">Median time</th>
              <th class="num">Mean time</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {candidates.map((candidate) => {
              const row = of(candidate.key);
              const counted = (row?.cases ?? 0) - (row?.unavailable ?? 0);
              return (
                <tr class={row?.best ? "best" : ""}>
                  <td>
                    {candidate.key}{" "}
                    {candidate.baseline ? <span class="chip baseline">in use</span> : null}
                    {row?.best ? <span class="chip ok">best</span> : null}
                  </td>
                  {compared.asked ? (
                    <>
                      <td class="num">
                        {compared.basis === "judged" ? (
                          <b>{score(row?.judged)}</b>
                        ) : (
                          <span class="muted">{score(row?.judged)}</span>
                        )}{" "}
                        <span class="muted">
                          judged {row?.settled ?? 0} of {counted}
                        </span>
                      </td>
                      <td class="num">
                        {compared.basis === "checks" ? (
                          <b>{score(row?.checks)}</b>
                        ) : (
                          score(row?.checks)
                        )}
                      </td>
                    </>
                  ) : (
                    <td class="num">
                      <b>{score(row?.score)}</b>
                    </td>
                  )}
                  <td>
                    {(baseline && row?.cases && against(compared, candidate.key, baseline)) || "–"}
                  </td>
                  <td class="num">
                    {row?.cases ?? 0} of {total}
                  </td>
                  <td class="num">{row?.failed ?? 0}</td>
                  <td class="num">{row?.unavailable ?? 0}</td>
                  <td class="num">{eur(row?.cost ?? 0)}</td>
                  <td class="num">{row?.cases ? eur(Math.round(row.cost / row.cases)) : "–"}</td>
                  <td class="num">{ms(row?.medianMs ?? null)}</td>
                  <td class="num">{ms(row?.meanMs ?? null)}</td>
                  <td>
                    {canMakeDefault &&
                    !candidate.baseline &&
                    !candidate.cascade &&
                    row?.cases === total &&
                    of(baseline)?.cases === total ? (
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
      <MoreAbout extras={extras} />
    </>
  );
};

/** One workload of a run as its pages draw it. */
export interface WorkloadView {
  compared: Compared;
  /** The run asked what the app asks today. */
  asApp: boolean;
  extras?: Extras | undefined;
}

export const RunPage: FC<{
  run: Run;
  views: Map<BenchWorkload, WorkloadView>;
  judgeModel: string | null;
}> = ({ run, views, judgeModel }) => {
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
        ([workload, candidates]) => {
          const view = views.get(workload);
          if (!view) return null;
          const { check, asked } = view.compared;
          return (
            <section aria-label={workload}>
              <div class="head">
                <h2>{workload}</h2>
                <a href={`/runs/${run.id}/w/${workload}`}>Every case</a>
              </div>
              {asked && check ? (
                <p class="muted">
                  {judgeModel} caught {check.caught} of {check.planted} planted faults here.
                </p>
              ) : null}
              {view.asApp ? null : (
                <p class="muted">
                  Measured with an older prompt, so it says nothing certain of the app today.
                </p>
              )}
              <SummaryTable
                runId={run.id}
                workload={workload}
                candidates={candidates}
                compared={view.compared}
                total={run.plan.datasets[workload]?.cases ?? 0}
                canMakeDefault={finished && view.asApp}
                extras={view.extras}
              />
            </section>
          );
        },
      )}
    </>
  );
};

export const ComparePage: FC<{
  run: Run;
  workload: BenchWorkload;
  candidates: Candidate[];
  results: CaseResult[];
  view: WorkloadView;
  /** Other runs of this workload, to set beside this one. */
  others: Run[];
}> = ({ run, workload, candidates, results, view, others }) => {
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
        compared={view.compared}
        total={run.plan.datasets[workload]?.cases ?? 0}
        canMakeDefault={finished && view.asApp}
        extras={view.extras}
      />
      {others.length ? (
        <form method="get" action="/compare" class="card">
          <input type="hidden" name="b" value={run.id} />
          <input type="hidden" name="w" value={workload} />
          <label>
            Set this run beside an earlier one, case by case{" "}
            <select name="a">
              {others.map((other) => (
                <option value={other.id}>{when(other.created_at)}</option>
              ))}
            </select>
          </label>{" "}
          <button type="submit">Compare</button>
        </form>
      ) : null}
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

/** One model in two runs of a workload. */
export interface BeforeAfter {
  key: string;
  before: number | null;
  after: number | null;
  difference: Difference;
  cases: { id: string; before: number | null; after: number | null }[];
}

export const TwoRunsPage: FC<{
  workload: string;
  a: { run: Run; version: string };
  b: { run: Run; version: string };
  sameCases: boolean;
  onChecks: boolean;
  models: BeforeAfter[];
}> = ({ workload, a, b, sameCases, onChecks, models }) => (
  <>
    <header class="head">
      <div>
        <h1>{workload}: two runs</h1>
        <p class="lede">
          Before: <a href={`/runs/${a.run.id}/w/${workload}`}>run of {when(a.run.created_at)}</a> (
          {a.version}). After:{" "}
          <a href={`/runs/${b.run.id}/w/${workload}`}>run of {when(b.run.created_at)}</a> (
          {b.version}).
        </p>
      </div>
    </header>
    {sameCases ? null : (
      <p class="notice">
        The dataset changed between the two: only cases with the same name are compared, and a case
        may have other words now.
      </p>
    )}
    {onChecks ? (
      <p class="notice">
        The same judge did not mark every answer of both runs, so they are compared on the checks
        alone.
      </p>
    ) : null}
    {models.length ? null : <p>No model was in both runs.</p>}
    {models.map((m) => (
      <section aria-label={m.key}>
        <h2>{m.key}</h2>
        <p>
          {score(m.before)} before, {score(m.after)} after. After is {inWords(m.difference)}.
        </p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Case</th>
                <th class="num">Before</th>
                <th class="num">After</th>
                <th class="num">Change</th>
              </tr>
            </thead>
            <tbody>
              {m.cases.map((c) => (
                <tr>
                  <td>
                    <a href={`/runs/${b.run.id}/w/${workload}/c/${encodeURIComponent(c.id)}`}>
                      {c.id}
                    </a>
                  </td>
                  <td class="num">{score(c.before)}</td>
                  <td class="num">{score(c.after)}</td>
                  <td class="num">
                    {c.before === null || c.after === null
                      ? "–"
                      : `${c.after > c.before ? "+" : ""}${(c.after - c.before).toFixed(3)}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    ))}
  </>
);

/** A setting's fields in the order they are written, for a person to read. */
function fields(setting: WorkloadSetting): [string, string][] {
  const names: Record<string, string> = {
    model: "Model",
    price: "Price",
    fallback: "Fallback",
    effort: "Level of thinking",
    chatEffort: "Level for a Chat answer",
    minSimilarity: "Least similarity of a match",
    queryInstruction: "What it is told about a search",
    caseField: "Field of the case",
    chunkBytes: "Bytes a piece",
  };
  return Object.entries(setting)
    .filter(([name, value]) => name !== "kind" && value !== undefined)
    .map(([name, value]) => [
      names[name] ?? name,
      name === "price"
        ? `$${setting.price.input} in, $${setting.price.output} out, per million`
        : String(value),
    ]);
}

export const MakeDefaultPage: FC<{
  run: Run;
  workload: string;
  candidate: Candidate;
  current: WorkloadSetting;
  /** What would be written, with the fallback kept. */
  setting: WorkloadSetting;
  score: number | null;
  cases: number;
  /** The comparison with the model in use, in words. */
  comparison: string | null;
  note: string | null;
  cutoff: Cutoff | null;
  error?: string;
}> = (props) => {
  const { run, workload, candidate, current, setting, comparison, note, cutoff, error } = props;
  const fallback = fallbackFor(candidate.setting, current);
  const before = new Map(fields(current));
  const after = new Map(fields(setting));
  return (
    <>
      <header class="head">
        <div>
          <h1>Make default</h1>
          <p class="lede">
            The app's {workload} uses <b>{current.model}</b> now. From the next call it would use{" "}
            <b>{candidate.key}</b>, scored {score(props.score)} on {props.cases} cases in this run.
          </p>
        </div>
      </header>
      {error ? (
        <p class="error" role="alert">
          {error}
        </p>
      ) : null}
      {comparison ? (
        <p>
          Against the one in use: <b>{comparison}</b>.
        </p>
      ) : null}
      {note ? <p class="notice">{note}</p> : null}
      <form method="post" action={`/runs/${run.id}/w/${workload}/default`} class="card">
        <input type="hidden" name="key" value={candidate.key} />
        <p>This writes the setting the admin portal writes, and logs the change with this run.</p>
        <table>
          <thead>
            <tr>
              <th>Field</th>
              <th>Now</th>
              <th>Then</th>
            </tr>
          </thead>
          <tbody>
            {[...new Set([...after.keys(), ...before.keys()])].map((name) => (
              <tr>
                <td>{name}</td>
                <td>{before.get(name) ?? "–"}</td>
                <td>{after.get(name) ?? "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {cutoff ? <p class="muted">The least similarity is {cutoffWords(cutoff)}.</p> : null}
        {fallback ? (
          <p>
            <label>
              <input type="checkbox" name="drop-fallback" value="on" /> Leave out the fallback, so
              nothing stands in when this model does not answer
            </label>
          </p>
        ) : null}
        <button type="submit" class="primary">
          Make {candidate.key} the default
        </button>{" "}
        <a href={`/runs/${run.id}`}>Cancel</a>
      </form>
    </>
  );
};

export const WorkloadsPage: FC<{
  rows: {
    runId: string;
    createdAt: number;
    workload: string;
    modelKey: string;
    score: number | null;
    cases: number;
    version: string;
    /** What is older in how it was measured, and whether a judge's marks are left out. */
    note: string;
  }[];
  workloads: {
    workload: string;
    version: string;
    prompt: string;
    cases: number;
    current: string;
  }[];
}> = ({ rows, workloads }) => (
  <>
    <header class="head">
      <div>
        <h1>Workloads</h1>
        <p class="lede">
          Each workload's dataset, the model in use, and every model's score in each run. Scores
          compare only within the same dataset, prompt and judge.
        </p>
      </div>
    </header>
    {workloads.map((w) => (
      <section aria-label={w.workload}>
        <h2>{w.workload}</h2>
        <p class="muted">
          {w.cases} cases · dataset {w.version}, prompt {w.prompt} · in use: {w.current}
        </p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Run</th>
                <th>Model</th>
                <th>Measured with</th>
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
                      {r.note}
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
