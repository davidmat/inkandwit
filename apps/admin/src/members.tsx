/** Members: the accounts, what can be done to one, and the step before a removal. */
import {
  INVITES_LEFT_MAX,
  type MemberFilter,
  type MemberSort,
  type PortalMember,
  type PortalMembers,
  type PortalWays,
} from "@library/schema";
import type { Child, FC } from "hono/jsx";
import { Day, When } from "./layout";
import { MemberLink, memberPath } from "./member-link";
import { type ListPlace, listHref, type Place, PlaceFields, placeHref } from "./place";

export function memberState(member: PortalMember): Child {
  if (member.state === "open") return "Open";
  if (member.state === "paused") return <span class="chip">Paused</span>;
  return (
    <>
      <span class="chip failed">Closed</span>{" "}
      {member.closedBy === "member" ? "by the member" : "by an admin"}, deleted on{" "}
      <Day at={member.removalAt ?? 0} />
    </>
  );
}

const MemberAction: FC<{
  member: PortalMember;
  change: string;
  label: string;
  danger?: boolean;
  place: Place;
}> = ({ member, change, label, danger, place }) => (
  <form method="post" action={`/members/${encodeURIComponent(member.id)}/${change}`}>
    <PlaceFields place={place} />
    <button
      type="submit"
      {...(danger ? { class: "danger" } : {})}
      aria-label={`${label}: ${member.name}`}
    >
      {label}
    </button>
  </form>
);

/** The account's address; one its member has not confirmed says so. */
export function memberEmail(member: PortalMember): Child {
  if (!member.email) return "No e-mail address yet";
  return member.emailVerified ? (
    member.email
  ) : (
    <>
      {member.email} <span class="chip">Not confirmed</span>
    </>
  );
}

/** What opens the account: its passkeys, and whether a Google account does (never which one). */
export function memberWays(member: PortalMember): Child {
  const ways = [
    ...(member.passkeys
      ? [`${member.passkeys} ${member.passkeys === 1 ? "passkey" : "passkeys"}`]
      : []),
    ...(member.google ? ["Google"] : []),
  ];
  return ways.length ? ways.join(", ") : <span class="muted">None</span>;
}

/** How many invitations the member has left, and behind the number the form that sets it. */
export const MemberInvites: FC<{
  member: PortalMember;
  place: Place;
  /** What was typed and refused. */
  typed?: string | undefined;
}> = ({ member, place, typed }) =>
  member.state === "leaving" ? (
    <span class="muted">None</span>
  ) : (
    <details class="set" open={typed !== undefined}>
      <summary aria-label={`${member.invitesLeft} left, set invitations: ${member.name}`}>
        {member.invitesLeft} left
      </summary>
      <form
        class="inline"
        method="post"
        action={`/members/${encodeURIComponent(member.id)}/invites`}
      >
        <PlaceFields place={place} />
        <input
          type="number"
          name="left"
          min="0"
          max={INVITES_LEFT_MAX}
          value={typed ?? member.invitesLeft}
          required
          aria-label={`Invitations left: ${member.name}`}
        />
        <button type="submit" aria-label={`Set invitations: ${member.name}`}>
          Set
        </button>
      </form>
    </details>
  );

/** What the admin can do to this account now. An admin's account is neither paused nor removed. */
export function memberActions(member: PortalMember, at: number, place: Place): Child {
  if (member.admin) return <span class="muted">An admin's account stays open</span>;
  if (member.state === "leaving")
    return (member.removalAt ?? 0) > at ? (
      <MemberAction member={member} change="restore" label="Reopen the account" place={place} />
    ) : (
      <span class="muted">Being deleted</span>
    );
  return (
    <div class="actions">
      {member.state === "paused" ? (
        <MemberAction member={member} change="resume" label="Resume" place={place} />
      ) : (
        <MemberAction member={member} change="pause" label="Pause" place={place} />
      )}
      <a
        class="button danger"
        href={
          place === "account"
            ? `${memberPath(member.id)}/remove?on=account`
            : listHref(place, `${memberPath(member.id)}/remove`)
        }
        aria-label={`Remove: ${member.name}`}
      >
        Remove…
      </a>
    </div>
  );
}

const STATES: Record<MemberFilter, string> = {
  everyone: "Everyone",
  open: "Open",
  paused: "Paused",
  leaving: "On the way out",
  unconfirmed: "Address not confirmed",
  "no-session": "No session now",
};
const SORTS: Record<MemberSort, string> = {
  joined: "Oldest account first",
  name: "Name",
  "signed-in": "Last signed in first",
};

/** Finding an account and narrowing the list: a form that only asks, so it changes nothing. */
const FindMembers: FC<{ place: ListPlace }> = ({ place }) => (
  <search aria-label="Find a member">
    <form method="get" action="/members">
      <div class="row">
        <label>
          Name or address, from its beginning
          <input type="search" name="find" maxlength={254} autocomplete="off" value={place.text} />
        </label>
        <label>
          Account
          <select name="state">
            {Object.entries(STATES).map(([value, words]) => (
              <option value={value} selected={place.state === value}>
                {words}
              </option>
            ))}
          </select>
        </label>
        <label>
          In the order of
          <select name="sort">
            {Object.entries(SORTS).map(([value, words]) => (
              <option value={value} selected={place.sort === value}>
                {words}
              </option>
            ))}
          </select>
        </label>
        <button type="submit">Show</button>
        {place.text || place.state !== "everyone" ? <a href="/members">Show everyone</a> : null}
      </div>
    </form>
  </search>
);

const COUNT = new Intl.NumberFormat("en-GB");

/** How many accounts the list holds, of how many there are, and which of them are here. */
function counted({ members, total, everyone, from }: PortalMembers, narrowed: boolean): string {
  const all = `${COUNT.format(everyone)} ${everyone === 1 ? "account" : "accounts"}`;
  const which = narrowed ? `${COUNT.format(total)} of ${all}` : all;
  if (!total) return `None of ${all}.`;
  if (!members.length) return `No account from here on: there are ${COUNT.format(total)}.`;
  if (members.length === total) return `${which}.`;
  return `${which}, ${COUNT.format(from + 1)} to ${COUNT.format(from + members.length)} here.`;
}

export const MembersPage: FC<{
  members: PortalMembers;
  place: ListPlace;
  ways: PortalWays;
  at: number;
  error?: string;
  /** The invitations typed for a member and refused. */
  typed?: { member: string; left: string };
}> = ({ members, place, ways, at, error, typed }) => (
  <>
    <header class="head">
      <div>
        <h1>Members</h1>
        <p class="lede">
          Every account. What a member saves, reads, highlights or asks is never shown here.
        </p>
      </div>
      <a class="button primary" href="/invites">
        Invite someone
      </a>
    </header>
    {error ? (
      <p class="error" role="alert">
        {error}
      </p>
    ) : null}
    <p class="muted">
      A paused account is refused everywhere and nothing runs for it; its library stays as it is,
      and resuming gives all of it back. A removed account is closed at once and deleted for good 30
      days later. Until that day it can be reopened. A member invites people from their own supply
      of invitations, in Membership; choose the number in the list to set how many one has left.
    </p>
    <FindMembers place={place} />
    <p class="muted">{counted(members, place.text !== "" || place.state !== "everyone")}</p>
    <section class="table-wrap" aria-label="Members" tabindex={0}>
      <table class="members stacked">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Account</th>
            <th scope="col">Joined</th>
            <th scope="col">Signs in with</th>
            <th scope="col">Last signed in</th>
            <th scope="col">Invitations</th>
            <th scope="col">
              <span class="muted">Change</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {members.members.map((member) => (
            <tr id={`member-${member.id}`}>
              <td class="whose">
                <strong>
                  <MemberLink id={member.id} name={member.name} />
                </strong>{" "}
                {member.admin ? <span class="chip">Admin</span> : null}
                <div class="muted">{memberEmail(member)}</div>
              </td>
              <td data-label="Account">{memberState(member)}</td>
              <td data-label="Joined">
                <Day at={member.joinedAt} />
              </td>
              <td data-label="Signs in with">{memberWays(member)}</td>
              <td class="when" data-label="Last signed in">
                {member.lastSignInAt === null ? (
                  <span class="muted">No session now</span>
                ) : (
                  <When at={member.lastSignInAt} />
                )}
              </td>
              <td data-label="Invitations">
                <MemberInvites
                  member={member}
                  place={place}
                  typed={typed?.member === member.id ? typed.left : undefined}
                />
              </td>
              <td class="actions-cell">{memberActions(member, at, place)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
    {members.total > members.members.length ? (
      <p class="pager row">
        {members.from ? <a href={listHref({ ...place, from: 0 })}>The first accounts</a> : null}
        {members.from + members.members.length < members.total && members.members.length ? (
          <a href={listHref({ ...place, from: members.from + members.members.length })}>
            The next accounts
          </a>
        ) : null}
      </p>
    ) : null}
    <form method="post" action="/ways/google" id="ways">
      <PlaceFields place={place} />
      <fieldset>
        <legend>Ways to sign in</legend>
        <p>
          <strong>Passkeys: always.</strong> Every account can have them, and the admin portal opens
          with nothing else.
        </p>
        {ways.google === "unset" ? (
          <p>
            <strong>Google: not set up.</strong> This environment has no Google client. Once its id
            and secret are GitHub secrets and a deploy has run, it can be turned on here.
          </p>
        ) : ways.google === "on" ? (
          <>
            <p>
              <strong>Google: on.</strong> An invited person can make the account with a Google
              account, and a member can add one in Membership. Which Google account opens an account
              is matched by Google's own id for it, never by an e-mail address.
            </p>
            <p class="muted">
              Turning it off stops signing in with Google at once. Sessions that are open stay open:
              pause an account that should be shut. A member who signs in with Google alone then
              needs a link by e-mail, or one you make, to get back in.
            </p>
            <input type="hidden" name="on" value="0" />
            <button type="submit">Turn Google off</button>
          </>
        ) : (
          <>
            <p>
              <strong>Google: off.</strong> Nobody is offered it. Turned on, an invited person can
              make the account with a Google account, and a member can add one in Membership.
            </p>
            <input type="hidden" name="on" value="1" />
            <button type="submit">Turn Google on</button>
          </>
        )}
      </fieldset>
    </form>
  </>
);

/** The step before a removal: what it does, and the button that does it. */
export const RemoveMemberPage: FC<{ member: PortalMember; place: Place; removalAt: number }> = ({
  member,
  place,
  removalAt,
}) => (
  <>
    <header class="head">
      <div>
        <h1>Remove {member.name}?</h1>
        <p class="lede">The account closes now and is deleted for good in 30 days.</p>
      </div>
    </header>
    <div class="card">
      <ul>
        <li>
          From now on {member.name} cannot sign in, and the extension and connectors of the account
          are refused. Nothing runs for it.
        </li>
        <li>
          On <Day at={removalAt} /> everything of the account is deleted: the library, its files,
          the Encyclopedia, the Librarian's memory and the account itself. That cannot be undone.
        </li>
        <li>Until that day you can reopen the account from its page, with all of it.</li>
      </ul>
      <form method="post" action={`/members/${encodeURIComponent(member.id)}/remove`}>
        <PlaceFields place={place} />
        <div class="actions">
          <button type="submit" class="danger">
            Remove {member.name}
          </button>
          <a class="button" href={placeHref(place, member.id)}>
            Keep the account
          </a>
        </div>
      </form>
    </div>
  </>
);
