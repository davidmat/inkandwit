import { type CreatedInvite, isFailed } from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { InvitesPage } from "../invites";
import { amount, need, page, type RefusedStatus, statusOf, type Typed, typedIn } from "../route";

export const routes = new Hono<PortalEnv>();

/** The invites page with what it needs, and whatever the last form answered. */
async function invitesPage(
  c: Context<PortalEnv>,
  extra: {
    created?: CreatedInvite;
    error?: string;
    limitsError?: string;
    /** What was typed into the form that was refused. */
    typed?: Typed;
    status?: RefusedStatus;
  } = {},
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
  const form = await typedIn(c);
  const [email, note] = [form.email?.trim(), form.note?.trim()];
  // The portal invites by address: a link with no address is not made here.
  if (!email)
    return invitesPage(c, {
      error: "Give the e-mail address to invite.",
      typed: form,
      status: 400,
    });
  const created = need(
    await library(c.env).createInvite(c.var.token, { email, ...(note ? { note } : {}) }),
  );
  if (!isFailed(created)) return invitesPage(c, { created });
  // A link that was not e-mailed exists in this answer only, so it is shown here and not after a
  // redirect.
  return invitesPage(c, {
    error:
      created.error === "invalid invite"
        ? "That is not an e-mail address, or the note has more than 200 characters."
        : created.error,
    typed: form,
    status: statusOf(created),
  });
});

routes.post("/invites/limits", async (c) => {
  const form = await typedIn(c);
  const set = need(
    await library(c.env).setLimits(c.var.token, {
      memberCeiling: amount(form.memberCeiling),
      newMemberInvites: amount(form.newMemberInvites),
    }),
  );
  if (isFailed(set))
    return invitesPage(c, { limitsError: set.error, typed: form, status: statusOf(set) });
  return c.redirect(doneAt("/invites", "limits-saved", { at: "limits" }), 303);
});

routes.post("/invites/:id/revoke", async (c) => {
  const id = c.req.param("id");
  const found = need(await library(c.env).revokeInvite(c.var.token, id));
  if (isFailed(found)) return invitesPage(c, { error: found.error, status: statusOf(found) });
  return c.redirect(doneAt("/invites", "invite-withdrawn", { at: `invite-${id}` }), 303);
});
