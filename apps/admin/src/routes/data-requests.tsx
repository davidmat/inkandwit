import { isFailed } from "@library/schema";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { DataRequestsPage } from "../data-requests";
import { doneAt } from "../done";
import { need, page, statusOf, typedIn } from "../route";

export const routes = new Hono<PortalEnv>();

// What members asked about their data (decision 966), and the answer to one.
routes.get("/data-requests", async (c) => {
  const requests = need(await library(c.env).dataRequests(c.var.token));
  return page(c, "Data requests", "data-requests", <DataRequestsPage requests={requests} />);
});

routes.post("/data-requests/:id/answer", async (c) => {
  const id = c.req.param("id");
  const typed = await typedIn(c);
  const done = need(await library(c.env).answerDataRequest(c.var.token, id, typed.answer ?? ""));
  if (!isFailed(done))
    return c.redirect(doneAt("/data-requests", "answered", { at: `request-${id}` }), 303);
  const requests = need(await library(c.env).dataRequests(c.var.token));
  return page(
    c,
    "Data requests",
    "data-requests",
    <DataRequestsPage requests={requests} refused={{ id, error: done.error, typed }} />,
    { status: statusOf(done) },
  );
});
