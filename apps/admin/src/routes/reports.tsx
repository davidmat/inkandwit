import { isFailed } from "@library/schema";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { copyName, ReportGonePage, ReportPage, ReportsPage } from "../reports";
import { need, page, statusOf, typedIn } from "../route";
import { isSure, NOT_SURE } from "../sure";

export const routes = new Hono<PortalEnv>();

// Reports (decisions 763 and 847): the pages members shared to have a problem looked at.
routes.get("/reports", async (c) => {
  const reports = need(await library(c.env).reports(c.var.token));
  return page(c, "Reports", "reports", <ReportsPage reports={reports} />);
});

routes.get("/reports/:id", async (c) => {
  const report = need(await library(c.env).report(c.var.token, c.req.param("id")));
  if (isFailed(report))
    return page(c, "Reports", "reports", <ReportGonePage message={report.error} />, {
      status: statusOf(report),
    });
  return page(
    c,
    report.title?.trim() || "A shared page",
    "reports",
    <ReportPage report={report} />,
  );
});

// The saved copy, as a file: a member's page is never drawn on the portal's own address. Asked
// for with a form, so that only the portal's own page can start the download and its record.
routes.post("/reports/:id/copy", async (c) => {
  const id = c.req.param("id");
  const copy = need(await library(c.env).reportCopy(c.var.token, id));
  if (isFailed(copy))
    return page(c, "Reports", "reports", <ReportGonePage message={copy.error} />, {
      status: statusOf(copy),
    });
  return c.body(copy.bytes, 200, {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${copyName(id, copy.contentType)}"`,
  });
});

// The answer ends the share (#758). What was written with a refused one is shown to be copied: the
// page itself is not drawn again, since each reading of it is a record of the audit log.
routes.post("/reports/:id/answer", async (c) => {
  const typed = await typedIn(c);
  if (!isSure(typed))
    return page(c, "Reports", "reports", <ReportGonePage message={NOT_SURE} typed={typed} />, {
      status: 400,
    });
  const done = need(
    await library(c.env).answerReport(c.var.token, c.req.param("id"), {
      answer: typed.what,
      words: (typed.words ?? "").replaceAll("\r\n", "\n"),
    }),
  );
  return isFailed(done)
    ? page(c, "Reports", "reports", <ReportGonePage message={done.error} typed={typed} />, {
        status: statusOf(done),
      })
    : c.redirect(doneAt("/reports", "report-answered"), 303);
});
