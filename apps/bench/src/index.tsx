/**
 * The model test bench's Worker (docs/test-bench.md; decision 331): an admin-only site that runs
 * any model on any workload against datasets from the corpus, and a `BenchRun` Workflow per run.
 */
import { settingOf, WORKLOAD_KIND, WorkloadConfig } from "@library/ai";
import type { AiCatalogueModel } from "@library/schema";
import { cleanLogs } from "@library/schema/logs";
import type { Context } from "hono";
import { Hono } from "hono";
import type { JSX } from "hono/jsx/jsx-runtime";
import { type BenchEnv, finishSignIn, library, requireAdmin, signOut, startSignIn } from "./auth";
import type { BenchWorkload } from "./cases";
import {
  against,
  type Basis,
  type Cutoff,
  caseValue,
  compared,
  cutoffOf,
  difference,
  judgeNote,
  kindShares,
  type Scored,
  trusted,
} from "./compare";
import { benchConfig, eurToMicro, monthOf } from "./config";
import { datasetIndex, loadDataset, loadPlanted } from "./datasets";
import {
  type BeforeAfter,
  CasePage,
  type Chrome,
  ComparePage,
  Layout,
  MakeDefaultPage,
  type NewRunForm,
  NewRunPage,
  RunPage,
  RunsPage,
  TwoRunsPage,
  type WorkloadChoice,
  WorkloadsPage,
  type WorkloadView,
} from "./pages";
import { asksAsTheApp, type Candidate, defaultSetting, scoringVersion, versionNote } from "./plan";
import { hasScorer, JUDGED } from "./scoring";
import {
  ACTIVE,
  caseResults,
  createRun,
  finishRun,
  getRun,
  history,
  JudgeChecks,
  listRuns,
  monthSpend,
  type Run,
  requestStop,
  scoredRows,
  workloadResults,
} from "./store";

export { BenchRun } from "./run";

import { planRun, type RunRequest } from "./start";

// No line of the log names a page or quotes a text (decision 1271).
cleanLogs();

const app = new Hono<BenchEnv>();

/** What every answer carries (decision 1085): the bench's pages run no script and load only their own. */
export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=31536000",
  "X-Robots-Tag": "noindex, nofollow",
};
app.use("*", async (c, next) => {
  await next();
  // The way back from signing in asks for a stricter referrer, which stays.
  for (const [name, value] of Object.entries(SECURITY_HEADERS))
    if (!c.res.headers.has(name)) c.res.headers.set(name, value);
});

app.get("/health", (c) =>
  c.json({ ok: true, service: "bench", environment: c.env.ENVIRONMENT, commit: c.env.COMMIT }),
);
app.get("/sign-in", startSignIn);
app.get("/auth", finishSignIn);
app.get("/signed-out", (c) =>
  c.html(
    '<!doctype html><title>Signed out</title><link rel="stylesheet" href="/bench.css"><main><h1>Signed out</h1><p><a href="/sign-in">Sign in again</a></p></main>',
  ),
);

app.use("*", requireAdmin);
app.post("/sign-out", signOut);

async function chrome(c: Context<BenchEnv>, current: Chrome["current"]): Promise<Chrome> {
  const bench = benchConfig(c.env);
  const { spent } = await monthSpend(c.env.DB, monthOf(Date.now()));
  return {
    environment: c.env.ENVIRONMENT,
    webOrigin: c.env.WEB_ORIGIN,
    month: { spent, budget: eurToMicro(bench.budget.monthEur) },
    current,
  };
}

async function page(
  c: Context<BenchEnv>,
  title: string,
  current: Chrome["current"],
  body: JSX.Element,
  options: { refresh?: boolean; status?: 200 | 400 | 404 | 409 } = {},
) {
  const html = await (
    <Layout title={title} chrome={await chrome(c, current)} refresh={options.refresh ?? false}>
      {body}
    </Layout>
  ).toString();
  return c.html(`<!doctype html>${html}`, options.status ?? 200);
}

async function configuration(env: Env) {
  const { config, catalogue } = await library(env).configuration();
  return { base: WorkloadConfig.parse(config), catalogue };
}

const benchWorkloads = (index: Awaited<ReturnType<typeof datasetIndex>>) =>
  (Object.keys(index) as BenchWorkload[]).filter(hasScorer);

/** A run the Workflow left (an error it could not record) is marked failed when looked at. */
async function settleAbandoned(env: Env, runId: string): Promise<void> {
  try {
    const instance = await env.RUNS.get(runId);
    const { status, error } = await instance.status();
    if (status === "errored" || status === "terminated")
      await finishRun(
        env.DB,
        runId,
        "failed",
        Date.now(),
        `The run's workflow ${status}: ${error?.message ?? "no reason given"}`,
      );
  } catch {
    // No instance yet, or the Workflows API is unreachable: leave the run as it is.
  }
}

/**
 * Settles every run the Workflow left, not only one someone opens: their holds would keep the
 * month's budget locked (#280). Asked where the month's budget is read or spent.
 */
async function settleAllAbandoned(env: Env): Promise<void> {
  const now = Date.now();
  // The runs checked longest ago, at most a few a request, and none checked in the last five
  // minutes: healthy long runs take their turn instead of filling every check.
  const { results } = await env.DB.prepare(
    `SELECT id FROM runs WHERE status IN (${ACTIVE.map(() => "?").join(", ")}) AND created_at < ?
     AND (checked_at IS NULL OR checked_at < ?)
     ORDER BY COALESCE(checked_at, 0), created_at LIMIT ${CHECKS_PER_REQUEST}`,
  )
    .bind(...ACTIVE, now - 60_000, now - 5 * 60_000)
    .all<{ id: string }>();
  if (results.length === 0) return;
  await env.DB.prepare(
    `UPDATE runs SET checked_at = ? WHERE id IN (${results.map(() => "?").join(", ")})`,
  )
    .bind(now, ...results.map(({ id }) => id))
    .run();
  await Promise.all(results.map(({ id }) => settleAbandoned(env, id)));
}

/** How many active runs one page load asks Workflows about. */
const CHECKS_PER_REQUEST = 5;

app.get("/", async (c) => {
  await settleAllAbandoned(c.env);
  const [runs, { base }] = await Promise.all([listRuns(c.env.DB), configuration(c.env)]);
  const index = await datasetIndex(c.env);
  const defaults = benchWorkloads(index).map((w) => ({
    workload: w,
    model: settingOf(base, w).model,
  }));
  return page(c, "Runs", "runs", <RunsPage runs={runs} defaults={defaults} />);
});

async function newRunChoices(env: Env) {
  const [{ base, catalogue }, index] = await Promise.all([configuration(env), datasetIndex(env)]);
  const choices: WorkloadChoice[] = benchWorkloads(index).map((workload) => ({
    workload,
    cases: index[workload]?.cases ?? 0,
    current: settingOf(base, workload),
    catalogue: catalogue.filter((m: AiCatalogueModel) => m.kind === WORKLOAD_KIND[workload]),
  }));
  return { base, catalogue, index, choices };
}

app.get("/runs/new", async (c) => {
  await settleAllAbandoned(c.env);
  const bench = benchConfig(c.env);
  const { choices } = await newRunChoices(c.env);
  const { spent, held } = await monthSpend(c.env.DB, monthOf(Date.now()));
  const form: NewRunForm = {
    workloads: [],
    models: {},
    typed: {},
    budgetEur: bench.budget.runEur,
    judged: true,
    cascade: [],
  };
  return page(
    c,
    "New run",
    "new",
    <NewRunPage
      choices={choices}
      form={form}
      errors={[]}
      estimate={null}
      monthLeft={Math.max(0, eurToMicro(bench.budget.monthEur) - spent - held)}
    />,
  );
});

app.post("/runs", async (c) => {
  await settleAllAbandoned(c.env);
  const bench = benchConfig(c.env);
  const body = await c.req.parseBody({ all: true });
  const list = (key: string) => {
    const value = body[key];
    return (Array.isArray(value) ? value : value === undefined ? [] : [value]).filter(
      (v): v is string => typeof v === "string",
    );
  };
  const { base, catalogue, choices } = await newRunChoices(c.env);
  const form: NewRunForm = {
    workloads: list("workload"),
    models: Object.fromEntries(choices.map((ch) => [ch.workload, list(`model:${ch.workload}`)])),
    typed: Object.fromEntries(
      choices.map((ch) => [ch.workload, list(`typed:${ch.workload}`)[0] ?? ""]),
    ),
    budgetEur: Number(list("budget")[0] ?? bench.budget.runEur),
    judged: list("judge").includes("on"),
    cascade: list("cascade"),
  };
  const { spent, held } = await monthSpend(c.env.DB, monthOf(Date.now()));
  const monthLeft = Math.max(0, eurToMicro(bench.budget.monthEur) - spent - held);
  const request: RunRequest = {
    workloads: Object.fromEntries(
      form.workloads.map((w) => [
        w,
        {
          models: form.models[w] ?? [],
          typed: form.typed[w] ?? "",
          cascade: form.cascade.includes(w),
        },
      ]),
    ),
    budgetEur: form.budgetEur,
    judged: form.judged,
  };
  const { plan, casesTotal, estimate, errors } = await planRun({
    request,
    base,
    catalogue,
    bench,
    dataset: (w) => loadDataset(c.env, w),
    planted: () => loadPlanted(c.env),
    monthLeft,
  });
  if (errors.length || list("action")[0] !== "start")
    return page(
      c,
      "New run",
      "new",
      <NewRunPage
        choices={choices}
        form={form}
        errors={errors}
        estimate={errors.length ? null : estimate}
        monthLeft={monthLeft}
      />,
      { status: errors.length ? 400 : 200 },
    );

  const id = crypto.randomUUID();
  await createRun(c.env.DB, {
    id,
    userId: c.var.user.userId,
    plan,
    budget: eurToMicro(form.budgetEur),
    casesTotal,
    at: Date.now(),
  });
  try {
    await c.env.RUNS.create({ id, params: { runId: id } });
  } catch (error) {
    await finishRun(
      c.env.DB,
      id,
      "failed",
      Date.now(),
      `The run could not start: ${String(error).slice(0, 200)}`,
    );
  }
  return c.redirect(`/runs/${id}`, 303);
});

/** Every workload of a run, compared (`compare.ts`). */
async function workloadViews(env: Env, run: Run): Promise<Map<BenchWorkload, WorkloadView>> {
  const [rows, checks, index] = await Promise.all([
    scoredRows(env.DB, run.id),
    JudgeChecks.read(env.DB),
    datasetIndex(env),
  ]);
  const views = new Map<BenchWorkload, WorkloadView>();
  for (const [workload, candidates] of Object.entries(run.plan.workloads) as [
    BenchWorkload,
    Candidate[],
  ][])
    views.set(workload, {
      compared: compared(
        rows.get(workload) ?? [],
        candidates.map((x) => x.key),
        {
          asked: run.plan.judged && JUDGED.includes(workload),
          check: checks.of(run.plan, workload),
        },
      ),
      asApp: asksAsTheApp(run.plan, workload, index[workload]),
      extras: await extrasOf(env, run.id, workload, candidates),
    });
  return views;
}

/** What only an embedding or a decision model's results say, from the parts of their scores. */
async function extrasOf(env: Env, runId: string, workload: BenchWorkload, candidates: Candidate[]) {
  if (workload !== "embed" && workload !== "decide") return undefined;
  const results = await workloadResults(env.DB, runId, workload);
  const parts = (key: string) =>
    results.filter((r) => r.modelKey === key && r.status === "ok").map((r) => r.parts);
  return workload === "embed"
    ? { cutoffs: new Map(candidates.map((x) => [x.key, cutoffOf(parts(x.key))])) }
    : { kinds: new Map(candidates.map((x) => [x.key, kindShares(parts(x.key))])) };
}

app.get("/runs/:id", async (c) => {
  const id = c.req.param("id");
  let run = await getRun(c.env.DB, id);
  if (!run) return c.notFound();
  if (ACTIVE.includes(run.status) && Date.now() - run.created_at > 60_000) {
    await settleAbandoned(c.env, id);
    run = (await getRun(c.env.DB, id)) ?? run;
  }
  const views = await workloadViews(c.env, run);
  return page(
    c,
    "Run",
    "runs",
    <RunPage run={run} views={views} judgeModel={run.plan.judgeModel} />,
    {
      refresh: ACTIVE.includes(run.status),
    },
  );
});

app.post("/runs/:id/stop", async (c) => {
  const id = c.req.param("id");
  await requestStop(c.env.DB, id);
  return c.redirect(`/runs/${id}`, 303);
});

const runWorkload = async (c: Context<BenchEnv>) => {
  const run = await getRun(c.env.DB, c.req.param("id") ?? "");
  const workload = c.req.param("workload") as BenchWorkload;
  const candidates = run?.plan.workloads[workload];
  return run && candidates ? { run, workload, candidates } : null;
};

app.get("/runs/:id/w/:workload", async (c) => {
  const found = await runWorkload(c);
  if (!found) return c.notFound();
  const { run, workload, candidates } = found;
  const [results, views, runs] = await Promise.all([
    workloadResults(c.env.DB, run.id, workload),
    workloadViews(c.env, run),
    listRuns(c.env.DB, 200),
  ]);
  const view = views.get(workload);
  if (!view) return c.notFound();
  return page(
    c,
    workload,
    "runs",
    <ComparePage
      run={run}
      workload={workload}
      candidates={candidates}
      results={results}
      view={view}
      others={runs
        .filter(
          (r) =>
            r.id !== run.id &&
            r.created_at <= run.created_at &&
            r.plan.workloads[workload] !== undefined,
        )
        .slice(0, 30)}
    />,
  );
});

app.get("/runs/:id/w/:workload/c/:caseId", async (c) => {
  const found = await runWorkload(c);
  if (!found) return c.notFound();
  const { run, workload } = found;
  const caseId = c.req.param("caseId");
  const results = await caseResults(c.env.DB, run.id, workload, caseId);
  if (!results.length) return c.notFound();
  const dataset = await loadDataset(c.env, workload);
  const caseData =
    dataset.version === run.plan.datasets[workload]?.version
      ? ((dataset.cases as { id: string }[]).find((x) => x.id === caseId) ?? null)
      : "The dataset has changed since this run.";
  return page(
    c,
    caseId,
    "runs",
    <CasePage
      run={run}
      workload={workload}
      caseId={caseId}
      caseData={caseData}
      results={results}
    />,
  );
});

/** Two runs of one workload set side by side, for what a changed prompt did (#1051). */
app.get("/compare", async (c) => {
  const workload = c.req.query("w") as BenchWorkload;
  const [before, after] = await Promise.all(
    [c.req.query("a"), c.req.query("b")].map((id) => getRun(c.env.DB, id ?? "")),
  );
  if (!before?.plan.workloads[workload] || !after?.plan.workloads[workload]) return c.notFound();
  const [a, b] = await Promise.all([
    workloadViews(c.env, before).then((v) => v.get(workload)?.compared),
    workloadViews(c.env, after).then((v) => v.get(workload)?.compared),
  ]);
  if (!a || !b) return c.notFound();
  const sameJudge =
    before.plan.judgeModel === after.plan.judgeModel &&
    before.plan.judgeVersion === after.plan.judgeVersion;
  const basis: Basis =
    a.basis === "plain" && b.basis === "plain"
      ? "plain"
      : a.basis === "judged" && b.basis === "judged" && sameJudge
        ? "judged"
        : "checks";
  const value = (row: Scored | undefined) =>
    !row || row.status === "unavailable" ? null : caseValue(row, basis);
  const mean = (rows: Scored[]) => {
    const values = rows.flatMap((r) => value(r) ?? []);
    return values.length ? values.reduce((x, y) => x + y, 0) / values.length : null;
  };
  const models: BeforeAfter[] = b.standings.flatMap(({ modelKey }) => {
    const was = a.rows.filter((r) => r.modelKey === modelKey);
    const is = b.rows.filter((r) => r.modelKey === modelKey);
    if (!was.length || !is.length) return [];
    const ids = is.map((r) => r.caseId).filter((id) => was.some((r) => r.caseId === id));
    const change = (x: { before: number | null; after: number | null }) =>
      (x.after ?? 0) - (x.before ?? 0);
    return [
      {
        key: modelKey,
        before: mean(was),
        after: mean(is),
        difference: difference(is, was, basis),
        cases: ids
          .map((id) => ({
            id,
            before: value(was.find((r) => r.caseId === id)),
            after: value(is.find((r) => r.caseId === id)),
          }))
          .sort((x, y) => change(x) - change(y)),
      },
    ];
  });
  return page(
    c,
    "Two runs",
    "runs",
    <TwoRunsPage
      workload={workload}
      a={{ run: before, version: scoringVersion(before.plan, workload, basis === "judged") }}
      b={{ run: after, version: scoringVersion(after.plan, workload, basis === "judged") }}
      sameCases={before.plan.datasets[workload]?.version === after.plan.datasets[workload]?.version}
      onChecks={basis === "checks"}
      models={models}
    />,
  );
});

/**
 * A candidate that may be made the default, with what would be written and what it is based on.
 * Only from a run that asked as the app asks today, where it and the model in use both finished the
 * whole dataset.
 */
async function defaultChoice(c: Context<BenchEnv>, key: string, keepFallback: boolean) {
  const found = await runWorkload(c);
  if (!found) return null;
  const { run, workload } = found;
  const candidate = found.candidates.find((x) => x.key === key && !x.baseline && !x.cascade);
  const baseline = found.candidates.find((x) => x.baseline);
  if (!candidate || !baseline || !["done", "budget", "stopped"].includes(run.status)) return null;
  const [views, { base }] = await Promise.all([workloadViews(c.env, run), configuration(c.env)]);
  const view = views.get(workload);
  const total = run.plan.datasets[workload]?.cases ?? -1;
  const standing = (k: string) => view?.compared.standings.find((s) => s.modelKey === k);
  const own = standing(key);
  if (!view?.asApp || own?.score == null) return null;
  if (own.cases !== total || standing(baseline.key)?.cases !== total) return null;
  const current = settingOf(base, workload);
  const cutoff: Cutoff | null = view.extras?.cutoffs?.get(key) ?? null;
  return {
    run,
    workload,
    candidate,
    current,
    cutoff,
    setting: defaultSetting(candidate.setting, current, {
      keepFallback,
      minSimilarity: cutoff?.minSimilarity ?? null,
    }),
    score: own.score,
    cases: own.cases,
    comparison: against(view.compared, key, baseline.key),
    note: judgeNote(view.compared),
    version: scoringVersion(run.plan, workload, view.compared.basis === "judged"),
  };
}

app.get("/runs/:id/w/:workload/default", async (c) => {
  const choice = await defaultChoice(c, c.req.query("key") ?? "", true);
  if (!choice) return c.notFound();
  return page(c, "Make default", "runs", <MakeDefaultPage {...choice} />);
});

app.post("/runs/:id/w/:workload/default", async (c) => {
  const body = await c.req.parseBody();
  const choice = await defaultChoice(
    c,
    typeof body.key === "string" ? body.key : "",
    body["drop-fallback"] !== "on",
  );
  if (!choice) return c.notFound();
  const result = await library(c.env).makeDefault(
    c.var.user.userId,
    choice.workload,
    choice.setting,
    {
      runId: choice.run.id,
      score: choice.score,
      cases: choice.cases,
      datasetVersion: choice.version,
      ...(choice.comparison ? { comparison: choice.comparison } : {}),
    },
  );
  if ("error" in result)
    return page(c, "Make default", "runs", <MakeDefaultPage {...choice} error={result.error} />, {
      status: 409,
    });
  return c.redirect("/workloads", 303);
});

app.get("/workloads", async (c) => {
  const [{ base }, index, rows, runs, checks] = await Promise.all([
    configuration(c.env),
    datasetIndex(c.env),
    history(c.env.DB),
    listRuns(c.env.DB, 200),
    JudgeChecks.read(c.env.DB),
  ]);
  const byId = new Map(runs.map((r) => [r.id, r]));
  const workloads = benchWorkloads(index).map((w) => ({
    workload: w,
    version: index[w]?.version ?? "",
    prompt: index[w]?.prompt ?? "",
    cases: index[w]?.cases ?? 0,
    current: settingOf(base, w).model,
  }));
  const past = rows.flatMap((r) => {
    const run = byId.get(r.runId);
    const today = index[r.workload];
    if (!run || !today) return [];
    const asked = run.plan.judged && JUDGED.includes(r.workload);
    // A workload counts as judged only when the judge is relied on and marked every answer.
    const all = rows.filter((x) => x.runId === r.runId && x.workload === r.workload);
    const judged =
      asked &&
      trusted(checks.of(run.plan, r.workload)) &&
      all.some((x) => x.marked > 0) &&
      all.every((x) => x.unmarked === 0);
    return [
      {
        ...r,
        score: asked && !judged ? r.checks : r.score,
        version: scoringVersion(run.plan, r.workload, judged),
        note: `${versionNote(run.plan, r.workload, today)}${asked && !judged ? " (checks alone)" : ""}`,
      },
    ];
  });
  return page(c, "Workloads", "workloads", <WorkloadsPage rows={past} workloads={workloads} />);
});

export { app };
export default app;
