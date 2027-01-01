/** Invites: inviting by address, the limits, and every invite that was made. */
import { type CreatedInvite, INVITE_DAYS, type Invite, type MemberLimits } from "@library/schema";
import type { Child, FC } from "hono/jsx";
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

export const InvitesPage: FC<{
  invites: Invite[];
  limits: MemberLimits;
  at: number;
  created?: CreatedInvite;
  error?: string;
  limitsError?: string;
  /** What was typed into the form that was refused. */
  typed?: Typed;
}> = ({ invites, limits, at, created, error, limitsError, typed }) => (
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
            E-mail address
            <input
              type="email"
              name="email"
              maxlength={254}
              autocomplete="off"
              value={typed?.email ?? ""}
              required
            />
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
            Send invite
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
    <section class="table-wrap" aria-label="Invites" tabindex={0}>
      <table>
        <thead>
          <tr>
            <th scope="col">For</th>
            <th scope="col">Sent by</th>
            <th scope="col">Made</th>
            <th scope="col">State</th>
            <th scope="col">
              <span class="muted">Withdraw</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {invites.map((invite) => {
            const open = invite.usedAt === null && !invite.revoked && invite.expiresAt > at;
            const whose = invite.email ?? invite.note;
            return (
              <tr id={`invite-${invite.id}`}>
                <td>{inviteFor(invite)}</td>
                <td>
                  <Named
                    id={invite.invitedById}
                    name={invite.invitedBy}
                    unknown="A removed account"
                  />
                </td>
                <td>
                  <When at={invite.createdAt} />
                </td>
                <td>{inviteState(invite, at)}</td>
                <td>
                  {open ? (
                    <form method="post" action={`/invites/${encodeURIComponent(invite.id)}/revoke`}>
                      <button
                        type="submit"
                        class="danger"
                        aria-label={`Withdraw the invite${whose ? ` for ${whose}` : ""}`}
                      >
                        Withdraw
                      </button>
                    </form>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
    {invites.length === 0 ? <p class="muted">No invites yet.</p> : null}
  </>
);
