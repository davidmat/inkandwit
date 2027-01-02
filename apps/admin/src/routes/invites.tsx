import {
  type CreatedInvite,
  INVITE_FILTERS,
  type InvitedAddress,
  type InviteFilter,
  isFailed,
} from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { InvitesPage } from "../invites";
import {
  amount,
  need,
  page,
  type RefusedStatus,
  start,
  statusOf,
  type Typed,
  typedIn,
} from "../route";

export const routes = new Hono<PortalEnv>();

/** The invites page with what it needs, and whatever the last form answered. */
async function invitesPage(
  c: Context<PortalEnv>,
  extra: {
    state?: InviteFilter;
    from?: number;
    created?: CreatedInvite;
    invited?: InvitedAddress[];
    error?: string;
    limitsError?: string;
    /** What was typed into the form that was refused. */
    typed?: Typed;
    status?: RefusedStatus;
  } = {},
) {
  const { status, state = "every", from = 0, ...shown } = extra;
  const list = need(await library(c.env).invites(c.var.token, from, state));
  const limits = need(await library(c.env).limits(c.var.token));
  return page(
    c,
    "Invites",
    "invites",
    <InvitesPage list={list} state={state} limits={limits} at={Date.now()} {...shown} />,
    status ? { status } : {},
  );
}

routes.get("/invites", (c) =>
  invitesPage(c, {
    state: INVITE_FILTERS.find((known) => known === c.req.query("state")) ?? "every",
    from: start(c.req.query("from")),
  }),
);

/** The addresses of a list as it was typed or pasted, also as `Ada <ada@example.org>`. */
const addressesIn = (typed: string) =>
  typed
    .split(/[\n,;]+/)
    .map((part) => (/<([^<>]*)>\s*$/.exec(part)?.[1] ?? part).trim())
    .filter(Boolean);

routes.post("/invites", async (c) => {
  const form = await typedIn(c);
  const [email, ...more] = addressesIn(form.email ?? "");
  const note = form.note?.trim();
  // The portal invites by address: a link with no address is not made here.
  if (!email)
    return invitesPage(c, {
      error: "Give the e-mail address to invite.",
      typed: form,
      status: 400,
    });
  if (more.length) {
    const made = need(
      await library(c.env).createInvites(c.var.token, {
        addresses: [email, ...more],
        ...(note ? { note } : {}),
      }),
    );
    if (isFailed(made))
      return invitesPage(c, { error: made.error, typed: form, status: statusOf(made) });
    // What another try can still invite stays in the form, to be corrected and sent.
    const left = made.invited.filter(({ outcome }) => outcome === "wrong" || outcome === "full");
    return invitesPage(c, {
      invited: made.invited,
      ...(left.length
        ? { typed: { email: left.map(({ address }) => address).join("\n"), note: note ?? "" } }
        : {}),
    });
  }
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

routes.post("/invites/:id/resend", async (c) => {
  const id = c.req.param("id");
  const sent = need(await library(c.env).resendInvite(c.var.token, id));
  if (isFailed(sent)) return invitesPage(c, { error: sent.error, status: statusOf(sent) });
  return c.redirect(doneAt("/invites", "invite-sent-again", { at: `invite-${id}` }), 303);
});

routes.post("/invites/:id/revoke", async (c) => {
  const id = c.req.param("id");
  const found = need(await library(c.env).revokeInvite(c.var.token, id));
  if (isFailed(found)) return invitesPage(c, { error: found.error, status: statusOf(found) });
  return c.redirect(doneAt("/invites", "invite-withdrawn", { at: `invite-${id}` }), 303);
});
