import { type AuditFind, isFailed, type OutsideReason, type OutsideStore } from "@library/schema";
import { Hono } from "hono";
import { AuditPage, NARROWED, type Narrowed } from "../audit";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { need, page, statusOf, typedIn } from "../route";

export const routes = new Hono<PortalEnv>();

/** The start of a day, in UTC as every time on the pages; undefined for what is no day. */
function dayStart(day: string | undefined): number | undefined {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day ?? "") ? Date.parse(`${day}T00:00:00Z`) : Number.NaN;
  return Number.isNaN(at) ? undefined : at;
}

/** What an address narrows the log to. An empty field narrows nothing, nor does a day that is none. */
function narrowedBy(query: Record<string, string>): Narrowed {
  return Object.fromEntries(
    NARROWED.map((name) => [name, (query[name] ?? "").trim()] as const).filter(
      ([name, value]) =>
        value && ((name !== "from" && name !== "to") || dayStart(value) !== undefined),
    ),
  );
}

function findOf({ action, admin, subject, ...days }: Narrowed): AuditFind {
  const from = dayStart(days.from);
  const to = dayStart(days.to);
  return {
    ...(action ? { action } : {}),
    ...(admin ? { admin } : {}),
    ...(subject ? { subject } : {}),
    ...(from === undefined ? {} : { from }),
    // The last day is one of those asked for.
    ...(to === undefined ? {} : { to: to + 86_400_000 }),
  };
}

routes.get("/audit", async (c) => {
  const before = c.req.query("before");
  const narrowed = narrowedBy(c.req.query());
  const log = need(await library(c.env).audit(c.var.token, before, findOf(narrowed)));
  return page(
    c,
    "Audit log",
    "audit",
    <AuditPage page={log} narrowed={narrowed} first={!before} />,
  );
});

// A reading with Cloudflare's own tools, which the portal cannot see: the admin writes it down
// (decisions 763 and 849). The service takes the form's own values and nothing else.
routes.post("/audit/outside", async (c) => {
  const form = await typedIn(c);
  const recorded = need(
    await library(c.env).recordOutsideRead(
      c.var.token,
      (form.reason ?? "") as OutsideReason,
      (form.store ?? "") as OutsideStore,
    ),
  );
  if (!isFailed(recorded)) return c.redirect(doneAt("/audit", "reading-recorded"), 303);
  const log = need(await library(c.env).audit(c.var.token));
  return page(
    c,
    "Audit log",
    "audit",
    <AuditPage page={log} first refused={{ error: recorded.error, typed: form }} />,
    {
      status: statusOf(recorded),
    },
  );
});
