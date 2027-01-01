import { isFailed, MOVES_ASKED } from "@library/schema";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { liveAt, refreshOf } from "../fresh";
import { need, page, statusOf } from "../route";
import { StoresPage } from "../stores";
import { isSure } from "../sure";

export const routes = new Hono<PortalEnv>();

// Where the libraries live, and the asking for moves into stores (decision 1164).
routes.get("/stores", async (c) => {
  const stores = need(await library(c.env).stores(c.var.token));
  const live = c.req.query("live") === "1";
  return page(c, "Stores", "stores", <StoresPage stores={stores} live={live} />, {
    // A move is the queue's work: whoever watches has the page look again while one is under way.
    ...refreshOf("/stores", live, stores.open > 0),
  });
});

routes.post("/stores/move", async (c) => {
  const form = await c.req.parseBody();
  const api = library(c.env);
  const live = form.live === "1";
  const back = live ? liveAt("/stores") : "/stores";
  // Only the form's own two values ask for anything, and only with the box ticked: a library that
  // has moved does not come back.
  const who = MOVES_ASKED.find((value) => value === form.who);
  if (!who || !isSure(form)) return c.redirect(back, 303);
  const asked = need(await api.askMoves(c.var.token, who));
  if (!isFailed(asked) && asked.asked > 0)
    return c.redirect(doneAt(back, "moves-asked", { n: asked.asked }), 303);
  const stores = need(await api.stores(c.var.token));
  const said = isFailed(asked)
    ? { error: asked.error }
    : { done: "Nothing was asked for: no library waits to be moved." };
  return page(c, "Stores", "stores", <StoresPage stores={stores} live={live} {...said} />, {
    status: isFailed(asked) ? statusOf(asked) : 200,
  });
});
