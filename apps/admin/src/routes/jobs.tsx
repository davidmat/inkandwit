import { isFailed } from "@library/schema";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { liveAt, refreshOf } from "../fresh";
import { JobPage, JobsPage } from "../jobs";
import { need, page, statusOf } from "../route";
import { JOBS } from "../words";

export const routes = new Hono<PortalEnv>();

routes.get("/jobs", async (c) => {
  const jobs = need(await library(c.env).jobs(c.var.token));
  const live = c.req.query("live") === "1";
  return page(c, "Background jobs", "jobs", <JobsPage jobs={jobs} live={live} now={Date.now()} />, {
    // A run asked for here is done by the queue: whoever watches has the page look again until then.
    ...refreshOf(
      "/jobs",
      live,
      jobs.some((job) => job.active),
    ),
  });
});

// One job's earlier runs (#764).
routes.get("/jobs/:job", async (c) => {
  const failed = c.req.query("show") === "failed";
  const before = c.req.query("before");
  const runs = need(
    await library(c.env).jobRuns(c.var.token, c.req.param("job"), {
      failed,
      ...(before ? { before } : {}),
    }),
  );
  if (isFailed(runs)) return c.notFound();
  const body = <JobPage page={runs} failed={failed} first={!before} now={Date.now()} />;
  return page(c, `${JOBS[runs.job].name}, background job`, "jobs", body);
});

routes.post("/jobs/:job/run", async (c) => {
  const job = c.req.param("job");
  const live = (await c.req.parseBody()).live === "1";
  const started = need(await library(c.env).runJob(c.var.token, job));
  if (!isFailed(started))
    return c.redirect(
      doneAt(live ? liveAt("/jobs") : "/jobs", "busy" in started ? "job-busy" : "job-asked", {
        at: job,
      }),
      303,
    );
  const jobs = need(await library(c.env).jobs(c.var.token));
  return page(
    c,
    "Background jobs",
    "jobs",
    <JobsPage jobs={jobs} live={live} now={Date.now()} error={{ job, message: started.error }} />,
    { status: statusOf(started) },
  );
});
