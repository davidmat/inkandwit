import { isFailed, type OutsideReason, type OutsideStore } from "@library/schema";
import { Hono } from "hono";
import { AuditPage } from "../audit";
import { library, type PortalEnv } from "../auth";
import { need, page } from "../route";

export const routes = new Hono<PortalEnv>();

routes.get("/audit", async (c) => {
  const before = c.req.query("before");
  const log = need(await library(c.env).audit(c.var.token, before));
  return page(c, "Audit log", "audit", <AuditPage page={log} first={!before} />);
});

// A reading with Cloudflare's own tools, which the portal cannot see: the admin writes it down
// (decisions 763 and 849). The service takes the form's own values and nothing else.
routes.post("/audit/outside", async (c) => {
  const form = await c.req.parseBody();
  const recorded = need(
    await library(c.env).recordOutsideRead(
      c.var.token,
      String(form.reason ?? "") as OutsideReason,
      String(form.store ?? "") as OutsideStore,
    ),
  );
  if (!isFailed(recorded)) return c.redirect("/audit", 303);
  const log = need(await library(c.env).audit(c.var.token));
  return page(c, "Audit log", "audit", <AuditPage page={log} first error={recorded.error} />, {
    status: 400,
  });
});
