import { isFailed } from "@library/schema";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { DataRequestsPage } from "../data-requests";
import { need, page } from "../route";

export const routes = new Hono<PortalEnv>();

// What members asked about their data (decision 966), and the answer to one.
routes.get("/data-requests", async (c) => {
  const requests = need(await library(c.env).dataRequests(c.var.token));
  return page(c, "Data requests", "data-requests", <DataRequestsPage requests={requests} />);
});

routes.post("/data-requests/:id/answer", async (c) => {
  const { answer } = await c.req.parseBody();
  const done = need(
    await library(c.env).answerDataRequest(
      c.var.token,
      c.req.param("id"),
      typeof answer === "string" ? answer : "",
    ),
  );
  if (!isFailed(done)) return c.redirect("/data-requests", 303);
  const requests = need(await library(c.env).dataRequests(c.var.token));
  return page(
    c,
    "Data requests",
    "data-requests",
    <DataRequestsPage requests={requests} error={done.error} />,
    { status: 409 },
  );
});
