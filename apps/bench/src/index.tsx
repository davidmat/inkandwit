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
import { benchConfig, eurToMicro, monthOf } from "./config";
import { datasetIndex, loadDataset } from "./datasets";
import {
  CasePage,
  type Chrome,
  ComparePage,
  Layout,
  MakeDefaultPage,
  type NewRunForm,
  NewRunPage,
  RunPage,
  RunsPage,
  type WorkloadChoice,
  WorkloadsPage,
} from "./pages";
import { asksAsTheApp, scoringVersion } from "./plan";
import { hasScorer, JUDGED } from "./scoring";
import {
  ACTIVE,
  caseResults,
  createRun,
  finishRun,
  getRun,
  history,
  listRuns,
  monthSpend,
  requestStop,
  summaries,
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
  };
  const { spent, held } = await monthSpend(c.env.DB, monthOf(Date.now()));
  const monthLeft = Math.max(0, eurToMicro(bench.budget.monthEur) - spent - held);
  const request: RunRequest = {
    workloads: Object.fromEntries(
      form.workloads.map((w) => [w, { models: form.models[w] ?? [], typed: form.typed[w] ?? "" }]),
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

app.get("/runs/:id", async (c) => {
  const id = c.req.param("id");
  let run = await getRun(c.env.DB, id);
  if (!run) return c.notFound();
  if (ACTIVE.includes(run.status) && Date.now() - run.created_at > 60_000) {
    await settleAbandoned(c.env, id);
    run = (await getRun(c.env.DB, id)) ?? run;
  }
  const rows = await summaries(c.env.DB, id);
  return page(
    c,
    "Run",
    "runs",
    <RunPage run={run} summaries={rows} judgeModel={run.plan.judgeModel} />,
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
  const [results, rows] = await Promise.all([
    workloadResults(c.env.DB, run.id, workload),
    summaries(c.env.DB, run.id),
  ]);
  return page(
    c,
    workload,
    "runs",
    <ComparePage
      run={run}
      workload={workload}
      candidates={candidates}
      results={results}
      summaries={rows}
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

async function defaultChoice(c: Context<BenchEnv>, key: string) {
  const found = await runWorkload(c);
  if (!found) return null;
  const candidate = found.candidates.find((x) => x.key === key && !x.baseline);
  if (!candidate) return null;
  const finished =
    found.run.status === "done" || found.run.status === "budget" || found.run.status === "stopped";
  const rows = (await summaries(c.env.DB, found.run.id)).filter(
    (s) => s.workload === found.workload,
  );
  const summary = rows.find((s) => s.modelKey === key);
  // Only on the same cases as the model in use: both finished the whole dataset.
  const total = found.run.plan.datasets[found.workload]?.cases ?? -1;
  const baseline = found.candidates.find((x) => x.baseline);
  const complete = (k: string | undefined) => rows.find((s) => s.modelKey === k)?.cases === total;
  return {
    ...found,
    candidate,
    // And only a run that asked as the app does: another prompt's score is not the model's.
    finished:
      finished &&
      asksAsTheApp(found.run.plan, found.workload) &&
      complete(key) &&
      complete(baseline?.key),
    summary,
  };
}

app.get("/runs/:id/w/:workload/default", async (c) => {
  const choice = await defaultChoice(c, c.req.query("key") ?? "");
  if (!choice?.finished || !choice.summary) return c.notFound();
  const { base } = await configuration(c.env);
  return page(
    c,
    "Make default",
    "runs",
    <MakeDefaultPage
      run={choice.run}
      workload={choice.workload}
      candidate={choice.candidate}
      current={settingOf(base, choice.workload)}
      summary={choice.summary}
    />,
  );
});

app.post("/runs/:id/w/:workload/default", async (c) => {
  const body = await c.req.parseBody();
  const choice = await defaultChoice(c, typeof body.key === "string" ? body.key : "");
  if (!choice?.finished || !choice.summary) return c.notFound();
  const result = await library(c.env).makeDefault(
    c.var.user.userId,
    choice.workload,
    choice.candidate.setting,
    {
      runId: choice.run.id,
      score: choice.summary.score ?? 0,
      cases: choice.summary.cases,
      datasetVersion: scoringVersion(choice.run.plan, choice.workload, JUDGED),
    },
  );
  if ("error" in result) {
    const { base } = await configuration(c.env);
    return page(
      c,
      "Make default",
      "runs",
      <MakeDefaultPage
        run={choice.run}
        workload={choice.workload}
        candidate={choice.candidate}
        current={settingOf(base, choice.workload)}
        summary={choice.summary}
        error={result.error}
      />,
      { status: 409 },
    );
  }
  return c.redirect("/workloads", 303);
});

app.get("/workloads", async (c) => {
  const [{ base }, index, rows, runs] = await Promise.all([
    configuration(c.env),
    datasetIndex(c.env),
    history(c.env.DB),
    listRuns(c.env.DB, 200),
  ]);
  const versions = new Map(runs.map((r) => [r.id, r]));
  const workloads = benchWorkloads(index).map((w) => ({
    workload: w,
    version: index[w]?.version ?? "",
    cases: index[w]?.cases ?? 0,
    current: settingOf(base, w).model,
  }));
  const withVersions = rows.map((r) => {
    const run = versions.get(r.runId);
    return { ...r, version: run ? scoringVersion(run.plan, r.workload, JUDGED) : "unknown" };
  });
  return page(
    c,
    "Workloads",
    "workloads",
    <WorkloadsPage rows={withVersions} workloads={workloads} />,
  );
});

export { app };
export default app;
