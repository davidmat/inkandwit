import { isFailed } from "@library/schema";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { JobsPage } from "../jobs";
import { need, page } from "../route";

export const routes = new Hono<PortalEnv>();

routes.get("/jobs", async (c) => {
  const jobs = need(await library(c.env).jobs(c.var.token));
  return page(c, "Background jobs", "jobs", <JobsPage jobs={jobs} />, {
    // A run asked for here is done by the queue: the page looks again until it has finished.
    ...(jobs.some((job) => job.active) ? { refresh: 5 } : {}),
  });
});

routes.post("/jobs/:job/run", async (c) => {
  const job = c.req.param("job");
  const started = need(await library(c.env).runJob(c.var.token, job));
  if (!isFailed(started)) return c.redirect(`/jobs#${encodeURIComponent(job)}`, 303);
  const jobs = need(await library(c.env).jobs(c.var.token));
  const known = jobs.some((state) => state.job === job);
  return page(
    c,
    "Background jobs",
    "jobs",
    <JobsPage jobs={jobs} error={{ job, message: started.error }} />,
    { status: known ? 503 : 404 },
  );
});
