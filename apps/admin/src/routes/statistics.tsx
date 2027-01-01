import { STAT_PERIODS } from "@library/schema";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { need, page } from "../route";
import { StatisticsPage } from "../statistics";

export const routes = new Hono<PortalEnv>();

// Statistics (decision 843): one of the page's own periods, thirty days when none is named.
routes.get("/statistics", async (c) => {
  const asked = Number(c.req.query("days"));
  const days = STAT_PERIODS.find((period) => period === asked) ?? 30;
  const statistics = need(await library(c.env).statistics(c.var.token, days));
  return page(
    c,
    "Statistics",
    "statistics",
    <StatisticsPage statistics={statistics} days={days} />,
  );
});
