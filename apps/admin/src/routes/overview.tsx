import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { OverviewPage } from "../overview";
import { need, page } from "../route";

export const routes = new Hono<PortalEnv>();

routes.get("/", async (c) => {
  const overview = need(await library(c.env).overview(c.var.token));
  return page(c, "Overview", "overview", <OverviewPage overview={overview} />);
});
