import { isFailed } from "@library/schema";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { IntegrationsPage } from "../integrations";
import { need, page, statusOf } from "../route";

export const routes = new Hono<PortalEnv>();

// Integrations (decision 844): each outside service with its switch, state and figures.
routes.get("/integrations", async (c) => {
  const integrations = need(await library(c.env).integrations(c.var.token));
  return page(c, "Integrations", "integrations", <IntegrationsPage integrations={integrations} />);
});

routes.post("/integrations/:id", async (c) => {
  const id = c.req.param("id");
  const form = await c.req.parseBody();
  // Only the form's own two values change anything.
  if (form.on !== "1" && form.on !== "0") return c.redirect("/integrations", 303);
  const on = form.on === "1";
  const set = need(await library(c.env).setIntegration(c.var.token, id, on));
  if (!isFailed(set))
    return c.redirect(doneAt("/integrations", on ? "service-on" : "service-off", { at: id }), 303);
  const integrations = need(await library(c.env).integrations(c.var.token));
  return page(
    c,
    "Integrations",
    "integrations",
    <IntegrationsPage integrations={integrations} error={{ id, message: set.error }} />,
    { status: statusOf(set) },
  );
});
