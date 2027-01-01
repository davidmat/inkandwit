/** Invites: inviting by address, the limits, and every invite that was made. */
import {
  type CreatedInvite,
  INVITE_DAYS,
  INVITES_AT_ONCE,
  type Invite,
  type InvitedAddress,
  type InviteFilter,
  type MemberLimits,
  type PortalInvites,
} from "@library/schema";
import type { Child, FC } from "hono/jsx";
import { InvitedList } from "./invited";
import { When } from "./layout";
import { MemberLink } from "./member-link";
import type { Typed } from "./route";

/** Somebody an invite names, as a link while the account exists. */
const Named: FC<{ id: string | null | undefined; name: string | null; unknown: string }> = ({
  id,
  name,
  unknown,
}) => (id && name !== null ? <MemberLink id={id} name={name} /> : <span>{name ?? unknown}</span>);

function inviteState(invite: Invite, at: number): Child {
  if (invite.usedAt !== null)
    return (
      <>
        Used by <Named id={invite.usedById} name={invite.usedBy} unknown="a removed account" />
      </>
    );
  if (invite.revoked) return "Withdrawn";
  if (invite.expiresAt <= at) return "Expired";
  return (
    <>
      Open until <When at={invite.expiresAt} />
    </>
  );
}

/** Who an invite is for: its address, with the admin's note, or a bare link. */
function inviteFor(invite: Invite): Child {
  const note = invite.note ? <span class="muted"> ({invite.note})</span> : null;
  if (!invite.email)
    return (
      <>
        <span class="muted">A link, no address</span>
        {note}
      </>
    );
  return (
    <>
      {invite.email}
      {note}
      {invite.sent ? null : (
        <>
          {" "}
          <span class="chip">Not e-mailed</span>
        </>
      )}
    </>
  );
}

const STATES: Record<InviteFilter, string> = {
  every: "Every invite",
  open: "Open",
  used: "Used",
  expired: "Expired",
  withdrawn: "Withdrawn",
};

/** The address of a part of the list. */
export function invitesHref(state: InviteFilter, from = 0): string {
  const query = new URLSearchParams({
    ...(state === "every" ? {} : { state }),
    ...(from ? { from: String(from) } : {}),
  }).toString();
  return query ? `/invites?${query}` : "/invites";
}

const COUNT = new Intl.NumberFormat("en-GB");

/** How many invites the list holds, and which of them are here. */
function counted({ invites, total, from }: PortalInvites, state: InviteFilter): string {
  if (!total) return state === "every" ? "No invites yet." : "No invite is in this state.";
  const all = `${COUNT.format(total)} ${total === 1 ? "invite" : "invites"}`;
  if (!invites.length) return `No invite from here on: there are ${COUNT.format(total)}.`;
  if (invites.length === total) return `${all}.`;
  return `${all}, ${COUNT.format(from + 1)} to ${COUNT.format(from + invites.length)} here.`;
}

const RowAction: FC<{ invite: Invite; action: "resend" | "revoke" }> = ({ invite, action }) => {
  const whose = invite.email ?? invite.note;
  return (
    <form method="post" action={`/invites/${encodeURIComponent(invite.id)}/${action}`}>
      <button
        type="submit"
        class={action === "revoke" ? "danger" : undefined}
        aria-label={`${action === "revoke" ? "Withdraw the invite" : "Send the invite again"}${whose ? ` for ${whose}` : ""}`}
      >
        {action === "revoke" ? "Withdraw" : "Send again"}
      </button>
    </form>
  );
};

export const InvitesPage: FC<{
  list: PortalInvites;
  state: InviteFilter;
  limits: MemberLimits;
  at: number;
  created?: CreatedInvite;
  /** What became of several addresses that were invited together. */
  invited?: InvitedAddress[];
  error?: string;
  limitsError?: string;
  /** What was typed into the form that was refused. */
  typed?: Typed;
}> = ({ list, state, limits, at, created, invited, error, limitsError, typed }) => (
  <>
    <header class="head">
      <div>
        <h1>Invites</h1>
        <p class="lede">
          An invite makes one account. It is e-mailed to its address, stays open for {INVITE_DAYS}{" "}
          days and works once. The link is in that message only: only its fingerprint is stored.
        </p>
      </div>
    </header>
    {created && created.link === null ? (
      <div class="notice" role="status">
        <p>
          <strong>Sent to {created.invite.email}.</strong> The link is in that message and nowhere
          else.
        </p>
      </div>
    ) : null}
    {created && created.link !== null ? (
      <div class="notice" role="status">
        <p>
          <strong>
            The message could not be sent. Copy this link now and pass it on yourself.
          </strong>{" "}
          It is shown this once and works once
          {created.invite.email ? `, for ${created.invite.email}` : ""}. The new member is asked to
          confirm the address in Membership.
        </p>
        <span class="link-once">{created.link}</span>
      </div>
    ) : null}
    {invited ? <InvitedList invited={invited} /> : null}
    {error ? (
      <p class="error" role="alert">
        {error}
      </p>
    ) : null}
    <form method="post" action="/invites">
      <fieldset>
        <legend>New invite</legend>
        <div class="row">
          <label>
            E-mail addresses, one on each line, {INVITES_AT_ONCE} at most
            <textarea name="email" rows={3} maxlength={20_000} autocomplete="off" required>
              {typed?.email ?? ""}
            </textarea>
          </label>
          <label>
            Note to yourself (not sent)
            <input
              type="text"
              name="note"
              maxlength={200}
              autocomplete="off"
              value={typed?.note ?? ""}
            />
          </label>
          <button class="primary" type="submit">
            Send invites
          </button>
        </div>
      </fieldset>
    </form>
    <form method="post" action="/invites/limits" id="limits">
      <fieldset>
        <legend>Limits</legend>
        <p class="muted">
          No invite is made, by you or by a member, once members and open invites together reach the
          ceiling. A member invites from their own supply; set what each has left under{" "}
          <a href="/members">Members</a>.
        </p>
        {limitsError ? (
          <p class="error" role="alert">
            {limitsError}
          </p>
        ) : null}
        <div class="row">
          <label>
            Ceiling on members
            <input
              type="number"
              name="memberCeiling"
              min="1"
              max="10000"
              value={typed?.memberCeiling ?? limits.memberCeiling}
              required
            />
          </label>
          <label>
            Invitations a new member starts with
            <input
              type="number"
              name="newMemberInvites"
              min="0"
              max="100"
              value={typed?.newMemberInvites ?? limits.newMemberInvites}
              required
            />
          </label>
          <button type="submit">Save limits</button>
        </div>
      </fieldset>
    </form>
    <search aria-label="Narrow the list of invites">
      <form method="get" action="/invites" id="list">
        <div class="row">
          <label>
            Show
            <select name="state">
              {Object.entries(STATES).map(([value, words]) => (
                <option value={value} selected={state === value}>
                  {words}
                </option>
              ))}
            </select>
          </label>
          <button type="submit">Show</button>
        </div>
      </form>
    </search>
    <p class="muted">{counted(list, state)}</p>
    <section class="table-wrap" aria-label="Invites" tabindex={0}>
      <table class="stacked">
        <thead>
          <tr>
            <th scope="col">For</th>
            <th scope="col">Sent by</th>
            <th scope="col">Made</th>
            <th scope="col">State</th>
            <th scope="col">
              <span class="muted">Change</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {list.invites.map((invite) => {
            const open = invite.usedAt === null && !invite.revoked && invite.expiresAt > at;
            return (
              <tr id={`invite-${invite.id}`}>
                <td>{inviteFor(invite)}</td>
                <td data-label="Sent by">
                  <Named
                    id={invite.invitedById}
                    name={invite.invitedBy}
                    unknown="A removed account"
                  />
                </td>
                <td data-label="Made">
                  <When at={invite.createdAt} />
                </td>
                <td data-label="State">{inviteState(invite, at)}</td>
                <td class="actions-cell">
                  {open ? (
                    <div class="actions">
                      {invite.email ? <RowAction invite={invite} action="resend" /> : null}
                      <RowAction invite={invite} action="revoke" />
                    </div>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
    {list.total > list.invites.length ? (
      <p class="pager row">
        {list.from ? <a href={invitesHref(state)}>The newest invites</a> : null}
        {list.invites.length && list.from + list.invites.length < list.total ? (
          <a href={invitesHref(state, list.from + list.invites.length)}>The next invites</a>
        ) : null}
      </p>
    ) : null}
  </>
);
