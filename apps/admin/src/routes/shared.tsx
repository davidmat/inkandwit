import { isFailed } from "@library/schema";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { need, page, statusOf, typedIn } from "../route";
import { SharedPage } from "../shared";

export const routes = new Hono<PortalEnv>();

// Shared work (decision 999): what is kept once for everybody, and removal by address.
routes.get("/shared-work", async (c) =>
  page(
    c,
    "Shared work",
    "shared",
    <SharedPage shared={need(await library(c.env).sharedWork(c.var.token))} />,
  ),
);

routes.post("/shared-work", async (c) => {
  const form = await typedIn(c);
  const api = library(c.env);
  // Only the form's own two values change anything.
  if (form.removed !== "1" && form.removed !== "0") return c.redirect("/shared-work", 303);
  const removed = form.removed === "1";
  const done = need(await api.setSharedRemoved(c.var.token, form.address ?? "", removed));
  const shared = need(await api.sharedWork(c.var.token));
  // Answered on the page itself: the address is in no link and no log.
  const said = isFailed(done)
    ? { error: done.error, typed: form }
    : {
        done: removed
          ? `${done.removed === 1 ? "1 piece of work was" : `${done.removed} pieces of work were`} removed. Nothing is kept for that address from now on.`
          : "Work for that address is shared again from now on.",
      };
  return page(c, "Shared work", "shared", <SharedPage shared={shared} {...said} />, {
    status: isFailed(done) ? statusOf(done) : 200,
  });
});

// The removals told again, after shared work's own database was lost (decision 1512).
routes.post("/shared-work/repeat", async (c) => {
  const api = library(c.env);
  const done = need(await api.repeatSharedRemovals(c.var.token));
  const shared = need(await api.sharedWork(c.var.token));
  const said = isFailed(done)
    ? { error: done.error }
    : {
        done: `Shared work was told ${done.told === 1 ? "1 removed address" : `${done.told} removed addresses`}. Nothing is kept for ${done.told === 1 ? "it" : "them"}.`,
      };
  return page(c, "Shared work", "shared", <SharedPage shared={shared} {...said} />, {
    status: isFailed(done) ? 400 : 200,
  });
});
