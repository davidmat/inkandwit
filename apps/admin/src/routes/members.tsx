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
import { MemberPage, NoMemberPage } from "../member";
import { MembersPage, RemoveMemberPage } from "../members";
import { type ListPlace, listHref, listPlace, type Place, placeHref, placeOf } from "../place";
import { amount, need, page, statusOf, type Typed, typedIn } from "../route";

export const routes = new Hono<PortalEnv>();

/** What the page says after each change. */
const CHANGED: Record<MemberChange, Done> = {
  pause: "paused",
  resume: "resumed",
  remove: "removed",
  restore: "restored",
};

/** The members page at a place of the list, and whatever the last form answered. */
async function membersPage(
  c: Context<PortalEnv>,
  place: ListPlace,
  /** What a form was refused with, and the invitations typed for a member. */
  refused?: { failed: Failed; typed?: { member: string; left: string } },
) {
  const { from, ...find } = place;
  const members = need(await library(c.env).members(c.var.token, from, find));
  const ways = need(await library(c.env).ways(c.var.token));
  return page(
    c,
    "Members",
    "members",
    <MembersPage
      members={members}
      place={place}
      ways={ways}
      at={Date.now()}
      {...(refused ? { error: refused.failed.error } : {})}
      {...(refused?.typed ? { typed: refused.typed } : {})}
    />,
    refused ? { status: statusOf(refused.failed) } : {},
  );
}

/** One account's page (#752). */
export async function memberPage(
  c: Context<PortalEnv>,
  id: string,
  /** What a form on it was refused with, and what was typed. */
  refused?: { failed: Failed; typed?: Typed },
) {
  const found = need(await library(c.env).member(c.var.token, id));
  const typed = refused?.typed ?? {};
  if (isFailed(found))
    return page(c, "No such account", "members", <NoMemberPage typed={typed} />, {
      status: statusOf(found),
    });
  return page(
    c,
    found.member.name,
    "members",
    <MemberPage
      detail={found}
      at={Date.now()}
      {...(refused ? { error: refused.failed.error } : {})}
      typed={typed}
    />,
    refused ? { status: statusOf(refused.failed) } : {},
  );
}

routes.get("/members", (c) => membersPage(c, listPlace(c.req.query())));
routes.get("/members/:id", (c) => memberPage(c, c.req.param("id")));

// How members sign in beside a passkey (decision 818).
routes.post("/ways/google", async (c) => {
  const form = await typedIn(c);
  const place = listPlace(form);
  // Only the form's own two values change anything.
  if (form.on !== "1" && form.on !== "0") return c.redirect(`${listHref(place)}#ways`, 303);
  const on = form.on === "1";
  const set = need(await library(c.env).setGoogle(c.var.token, on));
  if (isFailed(set)) return membersPage(c, place, { failed: set });
  return c.redirect(doneAt(listHref(place), on ? "google-on" : "google-off", { at: "ways" }), 303);
});

// The step before a removal: a page of its own, since the portal runs no script to ask with.
// The link says where it was pressed, and the answer goes back there.
routes.get("/members/:id/remove", async (c) => {
  const found = need(await library(c.env).member(c.var.token, c.req.param("id")));
  if (isFailed(found) || found.member.admin || found.member.state === "leaving")
    return c.notFound();
  return page(
    c,
    `Remove ${found.member.name}?`,
    "members",
    <RemoveMemberPage
      member={found.member}
      place={placeOf(c.req.query())}
      removalAt={Date.now() + REMOVAL_GRACE_DAYS * 86_400_000}
    />,
  );
});

/** After a change: back where the form was, at the account it was made to. */
const back = (place: Place, id: string, done: Done) =>
  doneAt(placeHref(place, id), done, place === "account" ? {} : { at: `member-${id}` });

routes.post("/members/:id/invites", async (c) => {
  const id = c.req.param("id");
  const form = await typedIn(c);
  const place = placeOf(form);
  const left = form.left ?? "";
  const set = need(await library(c.env).setInvites(c.var.token, id, amount(form.left)));
  if (!isFailed(set)) return c.redirect(back(place, id, "invitations-set"), 303);
  return place === "account"
    ? memberPage(c, id, { failed: set, typed: { left } })
    : membersPage(c, place, { failed: set, typed: { member: id, left } });
});

routes.post("/members/:id/:change", async (c) => {
  const id = c.req.param("id");
  const change = c.req.param("change") as MemberChange;
  if (!MEMBER_CHANGES.includes(change)) return c.notFound();
  const place = placeOf(await typedIn(c));
  const done = need(await library(c.env).changeMember(c.var.token, change, id));
  if (!isFailed(done)) return c.redirect(back(place, id, CHANGED[change]), 303);
  return place === "account"
    ? memberPage(c, id, { failed: done })
    : membersPage(c, place, { failed: done });
});
