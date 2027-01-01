import { type CreatedInvite, type Failed, isFailed } from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { RequestsPage } from "../requests";
import { need, page, type RefusedStatus, statusOf } from "../route";

export const routes = new Hono<PortalEnv>();

/** The requests page with what it needs, and whatever the last form answered. */
async function requestsPage(
  c: Context<PortalEnv>,
  extra: { created?: CreatedInvite; error?: string; status?: RefusedStatus } = {},
) {
  const requests = need(await library(c.env).requests(c.var.token));
  const { status, ...shown } = extra;
  return page(
    c,
    "Requests",
    "requests",
    <RequestsPage requests={requests} {...shown} />,
    status ? { status } : {},
  );
}

routes.get("/requests", (c) => requestsPage(c));

routes.post("/requests/open", async (c) => {
  const form = await c.req.parseBody();
  // Only the form's own two values change anything: a post without one neither opens nor closes.
  if (form.open !== "1" && form.open !== "0") return c.redirect("/requests#form", 303);
  const open = form.open === "1";
  need(await library(c.env).setRequestsOpen(c.var.token, open));
  return c.redirect(doneAt("/requests", open ? "form-open" : "form-closed", { at: "form" }), 303);
});

routes.post("/requests/:id/:answer", async (c) => {
  const [id, answer] = [c.req.param("id"), c.req.param("answer")];
  if (answer !== "approve" && answer !== "decline") return c.notFound();
  const refused = (failed: Failed) =>
    requestsPage(c, { error: failed.error, status: statusOf(failed) });
  if (answer === "decline") {
    const done = need(await library(c.env).declineRequest(c.var.token, id));
    return isFailed(done)
      ? refused(done)
      : c.redirect(doneAt("/requests", "request-declined"), 303);
  }
  const created = need(await library(c.env).approveRequest(c.var.token, id));
  // A link that was not e-mailed exists in this answer only, so it is shown here and not after a
  // redirect.
  return isFailed(created) ? refused(created) : requestsPage(c, { created });
});
