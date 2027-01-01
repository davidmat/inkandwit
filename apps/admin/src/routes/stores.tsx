import { isFailed, MOVES_ASKED } from "@library/schema";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { need, page, statusOf } from "../route";
import { StoresPage } from "../stores";

export const routes = new Hono<PortalEnv>();

// Where the libraries live, and the asking for moves into stores (decision 1164).
routes.get("/stores", async (c) => {
  const stores = need(await library(c.env).stores(c.var.token));
  return page(c, "Stores", "stores", <StoresPage stores={stores} />, {
    // A move is the queue's work: the page looks again while one is under way.
    ...(stores.open ? { refresh: 10 } : {}),
  });
});

routes.post("/stores/move", async (c) => {
  const form = await c.req.parseBody();
  const api = library(c.env);
  // Only the form's own two values ask for anything.
  const who = MOVES_ASKED.find((value) => value === form.who);
  if (!who) return c.redirect("/stores", 303);
  const asked = need(await api.askMoves(c.var.token, who));
  if (!isFailed(asked) && asked.asked > 0)
    return c.redirect(doneAt("/stores", "moves-asked", { n: asked.asked }), 303);
  const stores = need(await api.stores(c.var.token));
  const said = isFailed(asked)
    ? { error: asked.error }
    : { done: "Nothing was asked for: no library waits to be moved." };
  return page(c, "Stores", "stores", <StoresPage stores={stores} {...said} />, {
    status: isFailed(asked) ? statusOf(asked) : 200,
  });
});
