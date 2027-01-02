import { type Failed, FairUse, isFailed } from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { FairUsePage, fairUseHref, SureFairUsePage, stops } from "../fair-use";
import { memberPath } from "../member-link";
import { amount, need, page, start, statusOf, type Typed, typedIn } from "../route";
import { memberPage } from "./members";

export const routes = new Hono<PortalEnv>();

/** The fair-use page from the account at `from` on, and whatever the last form answered. */
async function fairUsePage(
  c: Context<PortalEnv>,
  { from = 0, held = false }: { from?: number; held?: boolean },
  /** What a form was refused with, and what was typed: a member's allowance, or the settings. */
  refused?: { failed: Failed } & ({ member: string; eur: string } | { settings: Typed }),
) {
  const fairUse = need(await library(c.env).fairUse(c.var.token, from, held));
  const shown = !refused
    ? {}
    : "settings" in refused
      ? { settingsError: refused.failed.error, typedSettings: refused.settings }
      : { error: refused.failed.error, typed: { member: refused.member, eur: refused.eur } };
  return page(
    c,
    "Fair use",
    "fair-use",
    <FairUsePage fairUse={fairUse} held={held} {...shown} />,
    refused ? { status: statusOf(refused.failed) } : {},
  );
}

const at = (fields: Typed) => ({ from: start(fields.from), held: fields.held === "1" });

routes.get("/fair-use", (c) => fairUsePage(c, at(c.req.query())));

routes.post("/fair-use", async (c) => {
  const form = await typedIn(c);
  const settings = {
    newMemberAllowanceEur: amount(form.newMemberAllowanceEur),
    ceilingEur: amount(form.ceilingEur),
    dailySaves: amount(form.dailySaves),
    dailyXPosts: amount(form.dailyXPosts),
    storageGb: amount(form.storageGb),
  };
  // Settings that stop something for everyone are asked about once more. Ones that cannot be
  // taken at all go on to the service, which says why.
  if (FairUse.safeParse(settings).success) {
    const now = need(await library(c.env).fairUse(c.var.token));
    const warnings = stops(now, settings);
    if (warnings.some(({ setting }) => !(form.sure ?? "").split(" ").includes(setting)))
      return page(
        c,
        "Save these settings?",
        "fair-use",
        <SureFairUsePage typed={form} warnings={warnings} />,
      );
  }
  const set = need(await library(c.env).setFairUse(c.var.token, settings));
  if (isFailed(set)) return fairUsePage(c, {}, { failed: set, settings: form });
  return c.redirect(doneAt("/fair-use", "fair-use-saved", { at: "settings" }), 303);
});

// The form says where it was: on a page of accounts, or on the account's own page.
routes.post("/fair-use/:id/allowance", async (c) => {
  const form = await typedIn(c);
  const id = c.req.param("id");
  const set = need(await library(c.env).setAllowance(c.var.token, id, amount(form.eur)));
  const eur = form.eur ?? "";
  if (form.on === "account") {
    if (isFailed(set)) return memberPage(c, id, { failed: set, typed: { eur } });
    return c.redirect(doneAt(memberPath(id), "allowance-set"), 303);
  }
  const { from, held } = at(form);
  if (isFailed(set)) return fairUsePage(c, { from, held }, { failed: set, member: id, eur });
  return c.redirect(doneAt(fairUseHref(held, from), "allowance-set", { at: `member-${id}` }), 303);
});
