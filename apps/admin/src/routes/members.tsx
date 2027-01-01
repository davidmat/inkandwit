import { isFailed, MEMBER_CHANGES, type MemberChange, REMOVAL_GRACE_DAYS } from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { MembersPage, RemoveMemberPage } from "../members";
import { need, page, start } from "../route";

export const routes = new Hono<PortalEnv>();

const membersAt = (from: number) => (from ? `/members?from=${from}` : "/members");

/** The members page from the account at `from` on, and whatever the last form answered. */
async function membersPage(
  c: Context<PortalEnv>,
  from: number,
  /** What a form was refused with, and the status for it: 404 when it named no member. */
  refused?: { error: string; member?: string; status: 400 | 409 },
) {
  const members = need(await library(c.env).members(c.var.token, from));
  const ways = need(await library(c.env).ways(c.var.token));
  const known = !refused?.member || members.members.some((m) => m.id === refused.member);
  return page(
    c,
    "Members",
    "members",
    <MembersPage
      members={members}
      ways={ways}
      at={Date.now()}
      {...(refused ? { error: refused.error } : {})}
    />,
    refused ? { status: known ? refused.status : 404 } : {},
  );
}

routes.get("/members", (c) => membersPage(c, start(c.req.query("from"))));

// How members sign in beside a passkey (decision 818).
routes.post("/ways/google", async (c) => {
  const form = await c.req.parseBody();
  const from = start(form.from);
  const back = `${membersAt(from)}#ways`;
  // Only the form's own two values change anything.
  if (form.on !== "1" && form.on !== "0") return c.redirect(back, 303);
  const set = need(await library(c.env).setGoogle(c.var.token, form.on === "1"));
  if (!isFailed(set)) return c.redirect(back, 303);
  return membersPage(c, from, { error: set.error, status: 409 });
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
  const form = await c.req.parseBody();
  const from = start(form.from);
  const set = need(
    await library(c.env).setInvites(c.var.token, c.req.param("id"), Number(form.left)),
  );
  if (!isFailed(set)) return c.redirect(membersAt(from), 303);
  return membersPage(c, from, { error: set.error, member: c.req.param("id"), status: 400 });
});

routes.post("/members/:id/:change", async (c) => {
  const change = c.req.param("change") as MemberChange;
  if (!MEMBER_CHANGES.includes(change)) return c.notFound();
  const from = start((await c.req.parseBody()).from);
  const done = need(await library(c.env).changeMember(c.var.token, change, c.req.param("id")));
  if (!isFailed(done)) return c.redirect(membersAt(from), 303);
  return membersPage(c, from, { error: done.error, member: c.req.param("id"), status: 409 });
});
