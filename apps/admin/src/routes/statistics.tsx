import { STAT_PERIODS } from "@library/schema";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { need, page } from "../route";
import { daysFile, StatisticsPage } from "../statistics";

export const routes = new Hono<PortalEnv>();

/** One of the page's own periods, thirty days when none is named. */
const periodOf = (asked: unknown) => STAT_PERIODS.find((period) => String(period) === asked) ?? 30;

// Statistics (decision 843).
routes.get("/statistics", async (c) => {
  const days = periodOf(c.req.query("days"));
  const statistics = need(await library(c.env).statistics(c.var.token, days));
  return page(
    c,
    "Statistics",
    "statistics",
    <StatisticsPage statistics={statistics} days={days} />,
  );
});

// "Day by day" as a file (#766). Asked for with a form, as a report's copy is, so that only the
// portal's own page can start the download and its record.
routes.post("/statistics/download", async (c) => {
  const days = periodOf((await c.req.parseBody()).days);
  const statistics = need(await library(c.env).downloadStatistics(c.var.token, days));
  return c.body(daysFile(statistics), 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="ink-and-wit-${days}-days.csv"`,
  });
});
