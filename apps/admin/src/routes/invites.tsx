import { type CreatedInvite, isFailed } from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { InvitesPage } from "../invites";
import { need, page } from "../route";

export const routes = new Hono<PortalEnv>();

/** The invites page with what it needs, and whatever the last form answered. */
async function invitesPage(
  c: Context<PortalEnv>,
  extra: { created?: CreatedInvite; error?: string; limitsError?: string; status?: 400 | 409 } = {},
) {
  const { invites } = need(await library(c.env).invites(c.var.token));
  const limits = need(await library(c.env).limits(c.var.token));
  const { status, ...shown } = extra;
  return page(
    c,
    "Invites",
    "invites",
    <InvitesPage invites={invites} limits={limits} at={Date.now()} {...shown} />,
    status ? { status } : {},
  );
}

routes.get("/invites", (c) => invitesPage(c));

routes.post("/invites", async (c) => {
  const form = await c.req.parseBody();
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const [email, note] = [text(form.email), text(form.note)];
  // The portal invites by address: a link with no address is not made here.
  if (!email) return invitesPage(c, { error: "Give the e-mail address to invite.", status: 400 });
  const created = need(
    await library(c.env).createInvite(c.var.token, { email, ...(note ? { note } : {}) }),
  );
  if (!isFailed(created)) return invitesPage(c, { created });
  // A link that was not e-mailed exists in this answer only, so it is shown here and not after a
  // redirect.
  return created.error === "invalid invite"
    ? invitesPage(c, {
        error: "That is not an e-mail address, or the note has more than 200 characters.",
        status: 400,
      })
    : invitesPage(c, { error: created.error, status: 409 });
});

routes.post("/invites/limits", async (c) => {
  const form = await c.req.parseBody();
  const set = need(
    await library(c.env).setLimits(c.var.token, {
      memberCeiling: Number(form.memberCeiling),
      newMemberInvites: Number(form.newMemberInvites),
    }),
  );
  if (isFailed(set)) return invitesPage(c, { limitsError: set.error, status: 400 });
  return c.redirect("/invites#limits", 303);
});

routes.post("/invites/:id/revoke", async (c) => {
  const found = need(await library(c.env).revokeInvite(c.var.token, c.req.param("id")));
  if (!isFailed(found)) return c.redirect("/invites", 303);
  return invitesPage(c, { error: found.error, status: 409 });
});
