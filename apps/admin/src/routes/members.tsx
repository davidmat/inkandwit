import {
  type Failed,
  isFailed,
  MEMBER_CHANGES,
  type MemberChange,
  REMOVAL_GRACE_DAYS,
} from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { type Done, doneAt } from "../done";
import { MembersPage, RemoveMemberPage } from "../members";
import { amount, need, page, start, statusOf, typedIn } from "../route";

export const routes = new Hono<PortalEnv>();

/** What the page says after each change. */
const CHANGED: Record<MemberChange, Done> = {
  pause: "paused",
  resume: "resumed",
  remove: "removed",
  restore: "restored",
};
const membersAt = (from: number) => (from ? `/members?from=${from}` : "/members");

/** The members page from the account at `from` on, and whatever the last form answered. */
async function membersPage(
  c: Context<PortalEnv>,
  from: number,
  /** What a form was refused with, and the invitations typed for a member. */
  refused?: { failed: Failed; typed?: { member: string; left: string } },
) {
  const members = need(await library(c.env).members(c.var.token, from));
  const ways = need(await library(c.env).ways(c.var.token));
  return page(
    c,
    "Members",
    "members",
    <MembersPage
      members={members}
      ways={ways}
      at={Date.now()}
      {...(refused ? { error: refused.failed.error } : {})}
      {...(refused?.typed ? { typed: refused.typed } : {})}
    />,
    refused ? { status: statusOf(refused.failed) } : {},
  );
}

routes.get("/members", (c) => membersPage(c, start(c.req.query("from"))));

// How members sign in beside a passkey (decision 818).
routes.post("/ways/google", async (c) => {
  const form = await c.req.parseBody();
  const from = start(form.from);

  // Only the form's own two values change anything.
  if (form.on !== "1" && form.on !== "0") return c.redirect(`${membersAt(from)}#ways`, 303);
  const on = form.on === "1";
  const set = need(await library(c.env).setGoogle(c.var.token, on));
  if (isFailed(set)) return membersPage(c, from, { failed: set });
  return c.redirect(doneAt(membersAt(from), on ? "google-on" : "google-off", { at: "ways" }), 303);
});

// The step before a removal: a page of its own, since the portal runs no script to ask with.
// The link says which page of accounts it was on, where the account is looked for.
routes.get("/members/:id/remove", async (c) => {
  const from = start(c.req.query("from"));
  const members = need(await library(c.env).members(c.var.token, from));
  const member = members.members.find((m) => m.id === c.req.param("id"));
  if (!member || member.admin || member.state === "leaving") return c.notFound();
  return page(
    c,
    `Remove ${member.name}?`,
    "members",
    <RemoveMemberPage
      member={member}
      from={from}
      removalAt={Date.now() + REMOVAL_GRACE_DAYS * 86_400_000}
    />,
  );
});

// Each form says which page of accounts it was on, so the answer comes back to that page.
routes.post("/members/:id/invites", async (c) => {
  const id = c.req.param("id");
  const form = await typedIn(c);
  const from = start(form.from);
  const set = need(await library(c.env).setInvites(c.var.token, id, amount(form.left)));
  if (isFailed(set))
    return membersPage(c, from, { failed: set, typed: { member: id, left: form.left ?? "" } });
  return c.redirect(doneAt(membersAt(from), "invitations-set", { at: `member-${id}` }), 303);
});

routes.post("/members/:id/:change", async (c) => {
  const id = c.req.param("id");
  const change = c.req.param("change") as MemberChange;
  if (!MEMBER_CHANGES.includes(change)) return c.notFound();
  const from = start((await c.req.parseBody()).from);
  const done = need(await library(c.env).changeMember(c.var.token, change, id));
  if (isFailed(done)) return membersPage(c, from, { failed: done });
  return c.redirect(doneAt(membersAt(from), CHANGED[change], { at: `member-${id}` }), 303);
});
