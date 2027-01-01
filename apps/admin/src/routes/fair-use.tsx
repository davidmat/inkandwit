import { type Failed, isFailed } from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { FairUsePage } from "../fair-use";
import { amount, need, page, start, statusOf, type Typed, typedIn } from "../route";

export const routes = new Hono<PortalEnv>();

const fairUseAt = (from: number) => (from ? `/fair-use?from=${from}` : "/fair-use");

/** The fair-use page from the account at `from` on, and whatever the last form answered. */
async function fairUsePage(
  c: Context<PortalEnv>,
  from: number,
  /** What a form was refused with, and what was typed: a member's allowance, or the settings. */
  refused?: { failed: Failed } & ({ member: string; eur: string } | { settings: Typed }),
) {
  const fairUse = need(await library(c.env).fairUse(c.var.token, from));
  const shown = !refused
    ? {}
    : "settings" in refused
      ? { settingsError: refused.failed.error, typedSettings: refused.settings }
      : { error: refused.failed.error, typed: { member: refused.member, eur: refused.eur } };
  return page(
    c,
    "Fair use",
    "fair-use",
    <FairUsePage fairUse={fairUse} {...shown} />,
    refused ? { status: statusOf(refused.failed) } : {},
  );
}

routes.get("/fair-use", (c) => fairUsePage(c, start(c.req.query("from"))));

routes.post("/fair-use", async (c) => {
  const form = await typedIn(c);
  const set = need(
    await library(c.env).setFairUse(c.var.token, {
      newMemberAllowanceEur: amount(form.newMemberAllowanceEur),
      ceilingEur: amount(form.ceilingEur),
      dailySaves: amount(form.dailySaves),
      dailyXPosts: amount(form.dailyXPosts),
      storageGb: amount(form.storageGb),
    }),
  );
  if (isFailed(set)) return fairUsePage(c, 0, { failed: set, settings: form });
  return c.redirect(doneAt("/fair-use", "fair-use-saved", { at: "settings" }), 303);
});

// The form says which page of accounts it was on, so the answer comes back to that page.
routes.post("/fair-use/:id/allowance", async (c) => {
  const form = await typedIn(c);
  const id = c.req.param("id");
  const from = start(form.from);
  const set = need(await library(c.env).setAllowance(c.var.token, id, amount(form.eur)));
  if (isFailed(set)) return fairUsePage(c, from, { failed: set, member: id, eur: form.eur ?? "" });
  return c.redirect(doneAt(fairUseAt(from), "allowance-set", { at: `member-${id}` }), 303);
});
