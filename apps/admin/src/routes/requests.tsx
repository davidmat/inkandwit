import { type CreatedInvite, isFailed, type RequestsApproved } from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { DeclineRequestsPage, RequestsPage } from "../requests";
import { need, page, type RefusedStatus, statusOf } from "../route";

export const routes = new Hono<PortalEnv>();

/** The requests page with what it needs, and whatever the last form answered. */
async function requestsPage(
  c: Context<PortalEnv>,
  extra: {
    created?: CreatedInvite;
    approved?: RequestsApproved;
    error?: string;
    status?: RefusedStatus;
  } = {},
) {
  const requests = need(await library(c.env).requests(c.var.token));
  const { status, ...shown } = extra;
  return page(
    c,
    "Requests",
    "requests",
    <RequestsPage requests={requests} at={Date.now()} {...shown} />,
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

/** The requests that were ticked, each once. */
const ticked = (values: unknown[]) => [
  ...new Set(values.filter((id): id is string => typeof id === "string" && id !== "")),
];
const tickedIn = async (c: Context<PortalEnv>) => ticked((await c.req.formData()).getAll("id"));
const NONE_TICKED = { error: "Tick the requests to answer first.", status: 400 } as const;

/** The invite made for one request, or why there is none. */
async function approve(c: Context<PortalEnv>, id: string) {
  const created = need(await library(c.env).approveRequest(c.var.token, id));
  // A link that was not e-mailed exists in this answer only, so it is shown here and not after a
  // redirect.
  return isFailed(created)
    ? requestsPage(c, { error: created.error, status: statusOf(created) })
    : requestsPage(c, { created });
}

routes.post("/requests/approve", async (c) => {
  const [id, ...more] = await tickedIn(c);
  if (!id) return requestsPage(c, NONE_TICKED);
  if (!more.length) return approve(c, id);
  const approved = need(await library(c.env).approveRequests(c.var.token, [id, ...more]));
  return requestsPage(c, { approved });
});

// Declining deletes what cannot be asked for again, so it is asked once more (#757): this page
// says which requests go, and only its button declines them.
routes.get("/requests/decline", async (c) => {
  const ids = ticked(c.req.queries("id") ?? []);
  if (!ids.length) return requestsPage(c, { error: NONE_TICKED.error });
  const { waiting } = need(await library(c.env).requests(c.var.token));
  const requests = waiting.filter(({ id }) => ids.includes(id));
  if (!requests.length) return requestsPage(c, GONE);
  return page(c, "Decline requests", "requests", <DeclineRequestsPage requests={requests} />);
});
const GONE = {
  error: "These requests are gone: they were answered already.",
  status: 404,
} as const;

routes.post("/requests/decline", async (c) => {
  const { declined } = need(await library(c.env).declineRequests(c.var.token, await tickedIn(c)));
  return declined
    ? c.redirect(doneAt("/requests", "requests-declined", { n: declined }), 303)
    : requestsPage(c, GONE);
});

routes.post("/requests/:id/approve", (c) => approve(c, c.req.param("id")));
