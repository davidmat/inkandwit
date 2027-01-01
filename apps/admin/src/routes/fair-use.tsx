import { isFailed } from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { FairUsePage } from "../fair-use";
import { amount, need, page, start } from "../route";

export const routes = new Hono<PortalEnv>();

const fairUseAt = (from: number) => (from ? `/fair-use?from=${from}` : "/fair-use");

/** The fair-use page from the account at `from` on, and whatever the last form answered. */
async function fairUsePage(
  c: Context<PortalEnv>,
  from: number,
  refused?: { error?: string; settingsError?: string; member?: string },
) {
  const fairUse = need(await library(c.env).fairUse(c.var.token, from));
  const known = !refused?.member || fairUse.members.some((m) => m.id === refused.member);
  const { member: _member, ...shown } = refused ?? {};
  return page(
    c,
    "Fair use",
    "fair-use",
    <FairUsePage fairUse={fairUse} {...shown} />,
    refused ? { status: known ? 400 : 404 } : {},
  );
}

routes.get("/fair-use", (c) => fairUsePage(c, start(c.req.query("from"))));

routes.post("/fair-use", async (c) => {
  const form = await c.req.parseBody();
  const set = need(
    await library(c.env).setFairUse(c.var.token, {
      newMemberAllowanceEur: amount(form.newMemberAllowanceEur),
      ceilingEur: amount(form.ceilingEur),
      dailySaves: amount(form.dailySaves),
      dailyXPosts: amount(form.dailyXPosts),
      storageGb: amount(form.storageGb),
    }),
  );
  if (isFailed(set)) return fairUsePage(c, 0, { settingsError: set.error });
  return c.redirect("/fair-use#settings", 303);
});

// The form says which page of accounts it was on, so the answer comes back to that page.
routes.post("/fair-use/:id/allowance", async (c) => {
  const form = await c.req.parseBody();
  const from = start(form.from);
  const set = need(
    await library(c.env).setAllowance(c.var.token, c.req.param("id"), amount(form.eur)),
  );
  if (!isFailed(set)) return c.redirect(fairUseAt(from), 303);
  return fairUsePage(c, from, { error: set.error, member: c.req.param("id") });
});
