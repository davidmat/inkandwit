/**
 * The portal's pages (docs/admin-portal.md): server-rendered Hono JSX in the Riso design system,
 * with no client script. Everything shown comes from `AdminService`, which returns accounts,
 * settings and counts, never a word from a library (decision 763).
 */
import type {
  AiCatalogueModel,
  AiSetting,
  AiSettings,
  AiWorkloadState,
  AuditEntry,
  AuditPage as AuditLogPage,
  CreatedInvite,
  FairUseLevel,
  Invite,
  InviteRequest,
  InviteRequests,
  JobName,
  JobRun,
  JobState,
  MemberLimits,
  PortalAdmin,
  PortalFairUse,
  PortalMember,
  PortalMembers,
  PortalOverview,
  PortalWays,
  WebSearchTrial,
} from "@library/schema";
import {
  ALLOWANCE_MAX_EUR,
  INVITE_DAYS,
  INVITES_LEFT_MAX,
  OUTSIDE_REASONS,
  OUTSIDE_STORES,
  REQUEST_DAYS,
  STORAGE_MAX_GB,
} from "@library/schema";
import type { Child, FC } from "hono/jsx";
import { size } from "./format";
import { modelOption, PRICE_UNIT, rankedModels } from "./models";
import { FEATURES, JOBS, OUTSIDE_REASON_WORDS, OUTSIDE_STORE_WORDS } from "./words";

export type Section =
  | "overview"
  | "members"
  | "invites"
  | "requests"
  | "reports"
  | "data-requests"
  | "fair-use"
  | "statistics"
  | "health"
  | "integrations"
  | "feeds"
  | "shared"
  | "stores"
  | "app-review"
  | "sign-up"
  | "iphone-app"
  | "models"
  | "jobs"
  | "audit";

export interface Chrome {
  environment: string;
  admin: PortalAdmin;
  webOrigin: string;
  benchOrigin: string;
  current: Section | null;
}

/** A time as the page shows it. The pages run no script, so every time is UTC and says so. */
export const When: FC<{ at: number | null }> = ({ at }) =>
  at === null ? (
    <>–</>
  ) : (
    <time datetime={new Date(at).toISOString()}>
      {new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC
    </time>
  );

const Head: FC<{ title: string; refresh?: number | string }> = ({ title, refresh }) => (
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    {refresh ? <meta http-equiv="refresh" content={String(refresh)} /> : null}
    <title>{title} · Admin portal · Ink &amp; Wit</title>
    <link rel="stylesheet" href="/admin.css" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  </head>
);

export const Layout: FC<{ title: string; chrome: Chrome; refresh?: number; children?: Child }> = ({
  title,
  chrome,
  refresh,
  children,
}) => {
  const nav = (href: string, label: string, key: Section) => (
    <a href={href} aria-current={chrome.current === key ? "page" : undefined}>
      {label}
    </a>
  );
  return (
    <html lang="en">
      <Head title={title} {...(refresh ? { refresh } : {})} />
      <body>
        <div class="shell">
          <nav class="side" aria-label="Admin portal">
            <div class="brand">Ink &amp; Wit</div>
            <div class="sub">Admin portal · {chrome.environment}</div>
            {nav("/", "Overview", "overview")}
            {nav("/members", "Members", "members")}
            {nav("/invites", "Invites", "invites")}
            {nav("/requests", "Requests", "requests")}
            {nav("/sign-up", "Sign-up", "sign-up")}
            {nav("/iphone-app", "iPhone app", "iphone-app")}
            {nav("/app-review", "App review", "app-review")}
            {nav("/reports", "Reports", "reports")}
            {nav("/data-requests", "Data requests", "data-requests")}
            {nav("/fair-use", "Fair use", "fair-use")}
            {nav("/statistics", "Statistics", "statistics")}
            {nav("/app-health", "Health", "health")}
            {nav("/models", "Models", "models")}
            {nav("/integrations", "Integrations", "integrations")}
            {nav("/feeds", "Feeds", "feeds")}
            {nav("/shared-work", "Shared work", "shared")}
            {nav("/stores", "Stores", "stores")}
            {nav("/jobs", "Background jobs", "jobs")}
            {nav("/audit", "Audit log", "audit")}
            <div class="who">
              Signed in as
              <b>{chrome.admin.name}</b>
            </div>
            <a href={chrome.benchOrigin}>Model test bench</a>
            <a href={chrome.webOrigin}>Back to the app</a>
            <form method="post" action="/sign-out">
              <button type="submit">Sign out</button>
            </form>
          </nav>
          <main>{children}</main>
        </div>
      </body>
    </html>
  );
};

/** A page outside the portal: its door, before or after a session. */
export const Door: FC<{ title: string; refresh?: string; children?: Child }> = ({
  title,
  refresh,
  children,
}) => (
  <html lang="en">
    <Head title={title} {...(refresh ? { refresh } : {})} />
    <body>
      <main class="door">
        <h1>{title}</h1>
        {children}
      </main>
    </body>
  </html>
);

const ACTIONS: Record<string, string> = {
  "portal.sign-in": "Signed in to the portal",
  "portal.sign-out": "Signed out of the portal",
  "model.set": "Chose a model",
  "model.reset": "Returned a model to its default",
  "reembed.restart": "Started re-embedding again",
  "websearch.try": "Tried a web search",
  "invite.create": "Made an invite",
  "invite.unsent": "Was shown an invite's link, its message not taken",
  "invite.revoke": "Withdrew an invite",
  "request.approve": "Approved a request with an invite",
  "request.decline": "Declined a request",
  "requests.set": "Opened or closed the request form",
  "ways.google": "Turned signing in with Google on or off",
  "app.oldest": "Set the oldest version of the iPhone app that is served",
  "sign-up.set": "Opened, closed or limited sign-up",
  "review.open": "Opened the way in for Apple's reviewer",
  "review.password": "Gave Apple's reviewer a new password",
  "review.close": "Closed the way in for Apple's reviewer",
  "job.run": "Ran a background job",
  "store.move": "Asked for a library to be moved into its store",
  "letters.resend": "Sent failed work again",
  "letters.drop": "Deleted failed work",
  "member.pause": "Paused a member",
  "member.resume": "Resumed a member",
  "member.remove": "Removed a member",
  "member.restore": "Took back a member's removal",
  "member.invites": "Set a member's invitations",
  "limits.set": "Changed the limits on membership",
  "member.allowance": "Set a member's monthly allowance",
  "fair-use.set": "Changed the fair-use settings",
  "integration.set": "Turned an outside service on or off",
  "data.answer": "Answered what a member asked about their data",
  "feed.change": "Changed a feed made from a page",
  "feed.repair": "Had a model write a feed's recipe again",
  "feed.pause": "Paused or resumed a feed made from a page",
  "feed.run": "Read the page of a feed",
  "feed.remove": "Deleted a feed made from a page",
  "shared.remove": "Removed the shared work made from a page",
  "shared.allow": "Let a page's work be shared again",
  "shared.repeat": "Told shared work again which pages were removed",
  "shared.unanswered": "Shared work did not answer that change, which may not have been made",
  "report.read": "Opened a page a member shared",
  "report.copy": "Downloaded the saved copy of a shared page",
  "outside.read": "Read a library's data outside the portal",
};
const VIA: Record<AuditEntry["via"], string> = {
  portal: "Portal",
  // The web app's admin page is gone (decision 871); its records stay, as every record does.
  app: "App's old admin page",
  bench: "Test bench",
};

const change = (value: unknown) =>
  value === null || value === undefined ? "" : JSON.stringify(value);

const AuditTable: FC<{ entries: AuditEntry[]; values?: boolean }> = ({ entries, values }) => (
  <section class="table-wrap" aria-label="The audit log" tabindex={0}>
    <table>
      <thead>
        <tr>
          <th scope="col">When</th>
          <th scope="col">Admin</th>
          <th scope="col">From</th>
          <th scope="col">What</th>
          <th scope="col">On</th>
          {values ? <th scope="col">Before</th> : null}
          {values ? <th scope="col">After</th> : null}
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => (
          <tr>
            <td>
              <When at={entry.at} />
            </td>
            <td>{entry.adminName}</td>
            <td>{VIA[entry.via]}</td>
            <td>{ACTIONS[entry.action] ?? entry.action}</td>
            <td>{entry.subject ?? ""}</td>
            {values ? <td class="change">{change(entry.before)}</td> : null}
            {values ? <td class="change">{change(entry.after)}</td> : null}
          </tr>
        ))}
      </tbody>
    </table>
  </section>
);

export const OverviewPage: FC<{ overview: PortalOverview }> = ({ overview }) => (
  <>
    <header class="head">
      <div>
        <h1>Overview</h1>
        <p class="lede">
          Accounts, settings and counts. Nothing from anyone's library is shown in this portal, but
          a page its member shared to have a problem looked at, under <a href="/reports">Reports</a>
          .
        </p>
      </div>
    </header>
    <div class="grid">
      <div class="card stat">
        <b>{overview.members}</b>
        {overview.members === 1 ? "member" : "members"}, {overview.admins} of them{" "}
        {overview.admins === 1 ? "an admin" : "admins"}
        {overview.paused ? `, ${overview.paused} paused` : ""}
        <a href="/members">Members</a>
      </div>
      {overview.leaving ? (
        <div class="card stat">
          <b>{overview.leaving}</b>
          {overview.leaving === 1 ? "account" : "accounts"} closed and waiting to be deleted
          <a href="/members">Members</a>
        </div>
      ) : null}
      <div class="card stat">
        <b>{overview.openInvites}</b>
        {overview.openInvites === 1 ? "invite" : "invites"} still open, room for{" "}
        {Math.max(
          0,
          overview.memberCeiling - (overview.members - overview.signedUp) - overview.openInvites,
        )}{" "}
        more under the ceiling of {overview.memberCeiling}
        <a href="/invites">Invites</a>
      </div>
      {overview.waitingRequests ? (
        <div class="card stat">
          <b>{overview.waitingRequests}</b>
          {overview.waitingRequests === 1 ? "request" : "requests"} for an invitation{" "}
          {overview.waitingRequests === 1 ? "waits" : "wait"} for your answer
          <a href="/requests">Requests</a>
        </div>
      ) : null}
      {overview.dataRequests.waiting ? (
        <div class="card stat">
          <b>{overview.dataRequests.waiting}</b>
          {overview.dataRequests.waiting === 1 ? "member's request" : "requests"} about personal
          data to answer
          {overview.dataRequests.overdue ? (
            <span class="chip failed">{overview.dataRequests.overdue} overdue</span>
          ) : null}
          <a href="/data-requests">Data requests</a>
        </div>
      ) : null}
      {overview.openReports ? (
        <div class="card stat">
          <b>{overview.openReports}</b>
          {overview.openReports === 1 ? "page is" : "pages are"} shared by{" "}
          {overview.openReports === 1 ? "its member" : "their members"}, to have a problem looked at
          <a href="/reports">Reports</a>
        </div>
      ) : null}
      <div class="card stat">
        <b>{overview.failedJobs}</b>
        {overview.failedJobs === 1 ? "background job" : "background jobs"} failed on the last run
        <a href="/jobs">Background jobs</a>
      </div>
      {overview.reembedding ? (
        <div class="card stat">
          <b>…</b>
          Every library is being re-embedded
          <a href="/models#embed">Models</a>
        </div>
      ) : null}
    </div>
    <section aria-labelledby="latest">
      <h2 id="latest">Latest in the audit log</h2>
      {overview.latest.length ? (
        <AuditTable entries={overview.latest} />
      ) : (
        <p class="muted">Nothing yet.</p>
      )}
      <p>
        <a href="/audit">The whole log</a>
      </p>
    </section>
  </>
);

/** A day as the pages show it: a removal happens on a day, not at a minute. */
const Day: FC<{ at: number }> = ({ at }) => (
  <time datetime={new Date(at).toISOString()}>{new Date(at).toISOString().slice(0, 10)}</time>
);

function memberState(member: PortalMember): Child {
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

/** The page of accounts a form was on, sent back with it so the answer returns there. */
const FromField: FC<{ from: number }> = ({ from }) =>
  from ? <input type="hidden" name="from" value={from} /> : null;

const MemberAction: FC<{
  member: PortalMember;
  change: string;
  label: string;
  danger?: boolean;
  from: number;
}> = ({ member, change, label, danger, from }) => (
  <form method="post" action={`/members/${encodeURIComponent(member.id)}/${change}`}>
    <FromField from={from} />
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
function memberEmail(member: PortalMember): Child {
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
function memberWays(member: PortalMember): Child {
  const ways = [
    ...(member.passkeys
      ? [`${member.passkeys} ${member.passkeys === 1 ? "passkey" : "passkeys"}`]
      : []),
    ...(member.google ? ["Google"] : []),
  ];
  return ways.length ? ways.join(", ") : <span class="muted">None</span>;
}

/** How many invitations the member has left, and behind the number the form that sets it. */
const MemberInvites: FC<{ member: PortalMember; from: number }> = ({ member, from }) =>
  member.state === "leaving" ? (
    <span class="muted">None</span>
  ) : (
    <details class="set">
      <summary aria-label={`${member.invitesLeft} left, set invitations: ${member.name}`}>
        {member.invitesLeft} left
      </summary>
      <form
        class="inline"
        method="post"
        action={`/members/${encodeURIComponent(member.id)}/invites`}
      >
        <FromField from={from} />
        <input
          type="number"
          name="left"
          min="0"
          max={INVITES_LEFT_MAX}
          value={member.invitesLeft}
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
function memberActions(member: PortalMember, at: number, from: number): Child {
  if (member.admin) return <span class="muted">An admin's account stays open</span>;
  if (member.state === "leaving")
    return (member.removalAt ?? 0) > at ? (
      <MemberAction member={member} change="restore" label="Reopen the account" from={from} />
    ) : (
      <span class="muted">Being deleted</span>
    );
  return (
    <div class="actions">
      {member.state === "paused" ? (
        <MemberAction member={member} change="resume" label="Resume" from={from} />
      ) : (
        <MemberAction member={member} change="pause" label="Pause" from={from} />
      )}
      <a
        class="button danger"
        href={`/members/${encodeURIComponent(member.id)}/remove${from ? `?from=${from}` : ""}`}
        aria-label={`Remove: ${member.name}`}
      >
        Remove…
      </a>
    </div>
  );
}

export const MembersPage: FC<{
  members: PortalMembers;
  ways: PortalWays;
  at: number;
  error?: string;
}> = ({ members, ways, at, error }) => (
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
    <section class="table-wrap" aria-label="Members" tabindex={0}>
      <table class="members">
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
            <tr>
              <td class="whose">
                <strong>{member.name}</strong>{" "}
                {member.admin ? <span class="chip">Admin</span> : null}
                <div class="muted">{memberEmail(member)}</div>
              </td>
              <td>{memberState(member)}</td>
              <td>
                <Day at={member.joinedAt} />
              </td>
              <td>{memberWays(member)}</td>
              <td class="when">
                {member.lastSignInAt === null ? (
                  <span class="muted">No session now</span>
                ) : (
                  <When at={member.lastSignInAt} />
                )}
              </td>
              <td>
                <MemberInvites member={member} from={members.from} />
              </td>
              <td>{memberActions(member, at, members.from)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
    {members.total > members.members.length ? (
      <p class="pager row">
        <span class="muted">
          {members.members.length
            ? `Accounts ${members.from + 1} to ${members.from + members.members.length} of ${members.total}, oldest first.`
            : `No account from here on: there are ${members.total}.`}
        </span>
        {members.from ? <a href="/members">The first accounts</a> : null}
        {members.from + members.members.length < members.total ? (
          <a href={`/members?from=${members.from + members.members.length}`}>The next accounts</a>
        ) : null}
      </p>
    ) : null}
    <form method="post" action="/ways/google" id="ways">
      <FromField from={members.from} />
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

export const EUROS = new Intl.NumberFormat("en-IE", {
  style: "currency",
  currency: "EUR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const MONTH = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const GIGABYTES = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });

/** What an account's level means, in the words the page explains above the table. */
const LEVEL: Record<FairUseLevel, string> = {
  normal: "Everything runs",
  reduced: "Its own initiatives wait",
  "essential-only": "Work on request waits",
  resting: "Everything that costs waits",
};

/**
 * Fair use (decisions 767 and 840): what everyone spent this month against the ceiling, each
 * member's spend and allowance, and the settings. A member is shown none of it.
 */
export const FairUsePage: FC<{
  fairUse: PortalFairUse;
  error?: string;
  settingsError?: string;
}> = ({ fairUse, error, settingsError }) => (
  <>
    <header class="head">
      <div>
        <h1>Fair use</h1>
        <p class="lede">
          What each member may use in a month, and what was used so far. A member is shown none of
          it: only that the Librarian is resting, when it is.
        </p>
      </div>
    </header>
    <p>
      <strong>
        {MONTH.format(fairUse.monthStart)}: {EUROS.format(fairUse.spentEur)} of{" "}
        {EUROS.format(fairUse.settings.ceilingEur)}
      </strong>{" "}
      spent by everyone together on model calls and posts read from X.
      {fairUse.atCeiling
        ? " The ceiling is reached: every account is held as at its whole allowance, until the month turns or you raise the ceiling."
        : ""}
    </p>
    <p class="muted">
      Below 80% of its allowance an account runs everything. From 80% the Librarian's own
      initiatives wait: suggestions, discovery and insight cards. From 100% work on request waits
      too: Chat, page writing, drafts and search by meaning. From 200% so do the summaries and
      transcripts of new saves. Saving, reading and search by keyword always go on, and what waited
      is taken up when the month turns or when you raise the allowance.
    </p>
    <p class="muted">
      What an account keeps in files is measured once a day from the files themselves: saved copies,
      uploads, recordings and captures. Up to {GIGABYTES.format(fairUse.settings.storageGb)} GB an
      account keeps everything. From there a new file waits: an upload, a file behind a link, the
      recording a transcript is made from and a capture's picture are refused with one line that
      says the library has no room, and names no amount. Links still save, and deleting an item
      permanently makes room at once.
    </p>
    {error ? (
      <p class="error" role="alert">
        {error}
      </p>
    ) : null}
    <section class="table-wrap" aria-label="Fair use by member" tabindex={0}>
      <table>
        <thead>
          <tr>
            <th scope="col">Member</th>
            <th scope="col" class="num">
              Spent this month
            </th>
            <th scope="col">Allowance a month, in euros</th>
            <th scope="col">Now</th>
            <th scope="col" class="num">
              Kept in files
            </th>
          </tr>
        </thead>
        <tbody>
          {fairUse.members.map((member) => (
            <tr>
              <td>{member.name}</td>
              <td class="num">{EUROS.format(member.spentEur)}</td>
              <td>
                <form
                  class="inline"
                  method="post"
                  action={`/fair-use/${encodeURIComponent(member.id)}/allowance`}
                >
                  <input
                    type="number"
                    name="eur"
                    min="0"
                    max={ALLOWANCE_MAX_EUR}
                    step="0.01"
                    value={member.allowanceEur}
                    required
                    aria-label={`Allowance in euros: ${member.name}`}
                  />
                  {fairUse.from ? <input type="hidden" name="from" value={fairUse.from} /> : null}
                  <button type="submit" aria-label={`Set allowance: ${member.name}`}>
                    Set
                  </button>
                </form>
              </td>
              <td>
                {member.level === "normal" ? (
                  <span class="muted">{LEVEL.normal}</span>
                ) : (
                  <span class="chip">{LEVEL[member.level]}</span>
                )}
              </td>
              <td class="num">
                {member.storedBytes === null ? (
                  <span class="muted">Not measured yet</span>
                ) : (
                  size(member.storedBytes)
                )}
                {member.full ? (
                  <>
                    {" "}
                    <span class="chip">No room for more files</span>
                  </>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
    {fairUse.total > fairUse.members.length ? (
      <p class="pager row">
        <span class="muted">
          {fairUse.members.length
            ? `Accounts ${fairUse.from + 1} to ${fairUse.from + fairUse.members.length} of ${fairUse.total}, oldest first.`
            : `No account from here on: there are ${fairUse.total}.`}
        </span>
        {fairUse.from ? <a href="/fair-use">The first accounts</a> : null}
        {fairUse.from + fairUse.members.length < fairUse.total ? (
          <a href={`/fair-use?from=${fairUse.from + fairUse.members.length}`}>The next accounts</a>
        ) : null}
      </p>
    ) : null}
    <form method="post" action="/fair-use" id="settings">
      <fieldset>
        <legend>Settings</legend>
        <p class="muted">
          A new member starts with the allowance set here; changing it changes no account that
          exists. A day's limits turn at midnight, UTC. Past the day's saves a member is asked to
          save again tomorrow, and past the day's X posts their saves of X links read the page.
        </p>
        {settingsError ? (
          <p class="error" role="alert">
            {settingsError}
          </p>
        ) : null}
        <div class="row">
          <label>
            A new member's allowance, in euros a month
            <input
              type="number"
              name="newMemberAllowanceEur"
              min="0"
              max={ALLOWANCE_MAX_EUR}
              step="0.01"
              value={fairUse.settings.newMemberAllowanceEur}
              required
            />
          </label>
          <label>
            Ceiling for everyone, in euros a month
            <input
              type="number"
              name="ceilingEur"
              min="0"
              max="100000"
              step="0.01"
              value={fairUse.settings.ceilingEur}
              required
            />
          </label>
          <label>
            Saves a member may make in a day
            <input
              type="number"
              name="dailySaves"
              min="0"
              max="100000"
              value={fairUse.settings.dailySaves}
              required
            />
          </label>
          <label>
            X posts read for a member in a day
            <input
              type="number"
              name="dailyXPosts"
              min="0"
              max="100000"
              value={fairUse.settings.dailyXPosts}
              required
            />
          </label>
          <label>
            What a member may keep in files, in gigabytes
            <input
              type="number"
              name="storageGb"
              min="0"
              max={STORAGE_MAX_GB}
              step="0.1"
              value={fairUse.settings.storageGb}
              required
            />
          </label>
          <button type="submit">Save settings</button>
        </div>
      </fieldset>
    </form>
  </>
);

/** The step before a removal: what it does, and the button that does it. */
export const RemoveMemberPage: FC<{ member: PortalMember; from: number; removalAt: number }> = ({
  member,
  from,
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
        <li>Until that day you can reopen the account from the members page, with all of it.</li>
      </ul>
      <form method="post" action={`/members/${encodeURIComponent(member.id)}/remove`}>
        <FromField from={from} />
        <div class="actions">
          <button type="submit" class="danger">
            Remove {member.name}
          </button>
          <a class="button" href={from ? `/members?from=${from}` : "/members"}>
            Keep the account
          </a>
        </div>
      </form>
    </div>
  </>
);

function inviteState(invite: Invite, at: number): Child {
  if (invite.usedAt !== null) return `Used by ${invite.usedBy ?? "a removed account"}`;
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
}> = ({ invites, limits, at, created, error, limitsError }) => (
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
            <input type="email" name="email" maxlength={254} autocomplete="off" required />
          </label>
          <label>
            Note to yourself (not sent)
            <input type="text" name="note" maxlength={200} autocomplete="off" />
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
              value={limits.memberCeiling}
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
              value={limits.newMemberInvites}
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
              <tr>
                <td>{inviteFor(invite)}</td>
                <td>{invite.invitedBy ?? <span class="muted">A removed account</span>}</td>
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

/** What is already known of a request's address, which decides whether it can be approved. */
function requestKnown(request: InviteRequest): Child {
  if (request.known === "member") return <span class="chip">Already a member</span>;
  if (request.known === "invited") return <span class="chip">Has an open invite</span>;
  return null;
}

const RequestAnswer: FC<{ request: InviteRequest; answer: "approve" | "decline" }> = ({
  request,
  answer,
}) => (
  <form method="post" action={`/requests/${encodeURIComponent(request.id)}/${answer}`}>
    <button
      type="submit"
      class={answer === "approve" ? "primary" : "danger"}
      aria-label={`${answer === "approve" ? "Approve" : "Decline"}: ${request.email}`}
    >
      {answer === "approve" ? "Approve" : "Decline"}
    </button>
  </form>
);

export const RequestsPage: FC<{
  requests: InviteRequests;
  created?: CreatedInvite;
  error?: string;
}> = ({ requests, created, error }) => (
  <>
    <header class="head">
      <div>
        <h1>Requests</h1>
        <p class="lede">
          People who asked for an invitation on the homepage. Approving e-mails an invite to the
          address. Declining deletes the request and sends nothing. A request nobody answers is
          deleted after {REQUEST_DAYS} days.
        </p>
      </div>
    </header>
    {created && created.link === null ? (
      <div class="notice" role="status">
        <p>
          <strong>Approved: an invite was sent to {created.invite.email}.</strong> It is listed
          under <a href="/invites">Invites</a>, and the request is gone.
        </p>
      </div>
    ) : null}
    {created && created.link !== null ? (
      <div class="notice" role="status">
        <p>
          <strong>
            Approved, but the message could not be sent. Copy this link now and pass it on yourself.
          </strong>{" "}
          It is shown this once and works once, for {created.invite.email}. The new member is asked
          to confirm the address in Membership.
        </p>
        <span class="link-once">{created.link}</span>
      </div>
    ) : null}
    {error ? (
      <p class="error" role="alert">
        {error}
      </p>
    ) : null}
    {requests.waiting.length ? (
      <section class="table-wrap" aria-label="Requests for an invitation" tabindex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Address</th>
              <th scope="col">What they wrote</th>
              <th scope="col">Asked</th>
              <th scope="col">Deleted on</th>
              <th scope="col">
                <span class="muted">Answer</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {requests.waiting.map((request) => (
              <tr>
                <td>
                  {request.email} {requestKnown(request)}
                </td>
                <td>{request.words ?? <span class="muted">Nothing</span>}</td>
                <td>
                  <When at={request.createdAt} />
                </td>
                <td>
                  <Day at={request.expiresAt} />
                </td>
                <td>
                  <div class="actions">
                    {request.known ? null : <RequestAnswer request={request} answer="approve" />}
                    <RequestAnswer request={request} answer="decline" />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    ) : (
      <p class="muted">No request waits.</p>
    )}
    <form method="post" action="/requests/open" id="form">
      <fieldset>
        <legend>The form on the homepage</legend>
        {requests.open ? (
          <p>
            <strong>Open.</strong> People can ask for an invitation. {requests.waiting.length} of{" "}
            {requests.max} places are taken: at {requests.max} waiting requests the form takes no
            more until you answer some.
          </p>
        ) : (
          <p>
            <strong>Closed.</strong> The form takes no request and says so. The requests above stay
            until you answer them.
          </p>
        )}
        <input type="hidden" name="open" value={requests.open ? "0" : "1"} />
        <button type="submit">{requests.open ? "Close the form" : "Open the form"}</button>
      </fieldset>
    </form>
  </>
);

const labelOf = (catalogue: AiCatalogueModel[], model: string) =>
  catalogue.find((m) => m.model === model)?.label ?? model;

const OtherFields: FC<{ current: AiSetting }> = ({ current }) => {
  switch (current.kind) {
    case "decision":
      return (
        <label>
          Where the case goes
          <select name="caseField">
            <option value="input" selected={current.caseField === "input"}>
              In “input”
            </option>
            <option value="state" selected={current.caseField === "state"}>
              In “state”
            </option>
          </select>
        </label>
      );
    case "embedding":
      return (
        <>
          <label>
            Protocol
            <select name="protocol">
              <option value="workers-ai" selected={current.protocol === "workers-ai"}>
                Workers AI
              </option>
              <option value="openai" selected={current.protocol === "openai"}>
                OpenAI
              </option>
            </select>
          </label>
          <label>
            Dimensions
            <input type="number" name="dimensions" min="1" step="1" value={current.dimensions} />
          </label>
          <label>
            Least similarity for a match
            <input
              type="number"
              name="minSimilarity"
              min="-1"
              max="1"
              step="any"
              value={current.minSimilarity}
            />
          </label>
        </>
      );
    case "speech":
      return (
        <label>
          Bytes of audio per request
          <input type="number" name="chunkBytes" min="1" step="1" value={current.chunkBytes} />
        </label>
      );
    case "search":
      return (
        <label>
          Results per search
          <input type="number" name="limit" min="1" max="10" step="1" value={current.limit} />
        </label>
      );
    default:
      return null;
  }
};

const Workload: FC<{
  state: AiWorkloadState;
  settings: AiSettings;
  error?: string;
  trial?: WebSearchTrial;
}> = ({ state, settings, error, trial }) => {
  const { workload, current } = state;
  const feature = FEATURES[workload];
  const models = rankedModels(settings.catalogue, state.kind, workload);
  const listed = models.some((m) => m.model === current.model);
  const fallback = current.kind === "chat" ? current.fallback : undefined;
  const takesFallback = current.kind === "chat" && workload !== "agent";
  const action = `/models/${workload}`;
  const heading = `workload-${workload}`;
  const reembed = settings.reembed;
  return (
    <section class="card workload" id={workload} aria-labelledby={heading}>
      <div>
        <h2 id={heading}>{feature.name}</h2>
        <p class="muted">{feature.does}</p>
      </div>
      <p class="now">
        Now: {labelOf(settings.catalogue, current.model)}
        {fallback ? `, falling back to ${labelOf(settings.catalogue, fallback)}` : ""}
        {state.changed ? (
          <>
            {" "}
            · chosen <When at={state.changed.at} />
          </>
        ) : (
          " · the default"
        )}
      </p>
      {error ? (
        <p class="error" role="alert">
          {error}
        </p>
      ) : null}
      <form method="post" action={action} class="row">
        <label>
          Model
          <select name="model" required>
            {listed ? null : (
              <option value="" selected>
                {current.model} (not on the list)
              </option>
            )}
            {models.map((m) => (
              <option value={m.model} selected={m.model === current.model}>
                {modelOption(m, workload)}
              </option>
            ))}
          </select>
        </label>
        {takesFallback ? (
          <label>
            Fallback, when the model fails
            <select name="fallback">
              <option value="" selected={!fallback}>
                None
              </option>
              {models.map((m) => (
                <option value={m.model} selected={m.model === fallback}>
                  {m.label} ({m.provider})
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button class="primary" type="submit">
          Use this model
        </button>
      </form>
      {state.changed ? (
        <form method="post" action={`${action}/reset`}>
          <button type="submit">
            Reset to the default ({labelOf(settings.catalogue, state.default.model)})
          </button>
        </form>
      ) : null}
      <details>
        <summary>A model that is not on the list</summary>
        <form method="post" action={action} class="row">
          <input type="hidden" name="other" value="1" />
          <label>
            Model name, as the gateway knows it
            <input type="text" name="name" maxlength={200} required autocomplete="off" />
          </label>
          <OtherFields current={current} />
          <label>
            Price in ({PRICE_UNIT[state.kind]})
            <input type="number" name="priceInput" min="0" step="any" value={current.price.input} />
          </label>
          <label>
            Price out
            <input
              type="number"
              name="priceOutput"
              min="0"
              step="any"
              value={current.price.output}
            />
          </label>
          {takesFallback ? (
            <label>
              Fallback model name
              <input type="text" name="fallback" maxlength={200} autocomplete="off" />
            </label>
          ) : null}
          <button type="submit">Use this model</button>
        </form>
      </details>
      {workload === "embed" ? (
        <>
          <p class="notice">
            Changing this model re-embeds every library, which takes a while and is paid for in
            embedding calls. The model must write vectors of {settings.embedDimensions} dimensions.
          </p>
          {reembed ? (
            <p role="status">
              {reembed.running ? (
                <>
                  Re-embedding every library with {labelOf(settings.catalogue, reembed.model)}:{" "}
                  {reembed.done} of {reembed.total} done.
                </>
              ) : (
                <>
                  Every library was re-embedded with {labelOf(settings.catalogue, reembed.model)},{" "}
                  <When at={reembed.finishedAt} />.
                </>
              )}
            </p>
          ) : null}
          {reembed?.running ? (
            <form method="post" action="/models/embed/reembed">
              <button type="submit">Start re-embedding again</button>
            </form>
          ) : null}
        </>
      ) : null}
      {workload === "websearch" ? (
        <>
          <form method="post" action="/models/websearch/try" class="row">
            <label>
              Try one search, to see that the provider's key works
              <input type="search" name="query" minlength={2} maxlength={300} required />
            </label>
            <button type="submit">Search</button>
          </form>
          {trial ? (
            <div class="notice" role="status">
              {trial.ok ? (
                <>
                  <p>
                    {trial.provider} answered “{trial.query}” with {trial.results.length}{" "}
                    {trial.results.length === 1 ? "result" : "results"}.
                  </p>
                  <ul>
                    {trial.results.map((result) => (
                      <li>
                        {result.title} <span class="muted">{result.url}</span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p class="error">
                  {trial.provider} did not answer: {trial.error ?? "no reason given"}
                </p>
              )}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
};

export const ModelsPage: FC<{
  settings: AiSettings;
  error?: { workload: string; message: string };
  trial?: WebSearchTrial;
}> = ({ settings, error, trial }) => (
  <>
    <header class="head">
      <div>
        <h1>Models</h1>
        <p class="lede">
          The model behind each thing the app does with AI, for every account. A change is in use
          within seconds. Models are ranked by their score on the test bench.
        </p>
      </div>
    </header>
    {settings.workloads.map((state) => (
      <Workload
        state={state}
        settings={settings}
        {...(error?.workload === state.workload ? { error: error.message } : {})}
        {...(trial && state.workload === "websearch" ? { trial } : {})}
      />
    ))}
  </>
);

function result(job: JobName, counts: Record<string, number> | null): string {
  const labels = JOBS[job].counts;
  const parts = Object.entries(counts ?? {})
    .filter(([key, n]) => n > 0 && labels[key])
    .map(([key, n]) => `${n} ${(labels[key] as [string, string])[n === 1 ? 0 : 1]}`);
  return parts.length ? parts.join(", ") : "nothing was due";
}

const LastRun: FC<{ job: JobName; run: JobRun | null }> = ({ job, run }) => {
  if (!run) return <span class="muted">Not run yet</span>;
  const who = run.trigger === "cron" ? "on schedule" : `by ${run.by ?? "an admin"}`;
  return (
    <>
      <span class={`chip ${run.status === "failed" ? "failed" : "ok"}`}>
        {run.status === "failed" ? "Failed" : "Ran"}
      </span>{" "}
      <When at={run.finishedAt ?? run.queuedAt} />, {who}:{" "}
      {run.status === "failed" ? (run.error ?? "no reason given") : result(job, run.result)}
    </>
  );
};

export const JobsPage: FC<{ jobs: JobState[]; error?: { job: string; message: string } }> = ({
  jobs,
  error,
}) => (
  <>
    <header class="head">
      <div>
        <h1>Background jobs</h1>
        <p class="lede">
          Every step of the 15-minute schedule, with its last run. Each is safe to run twice. An
          error's text is shown without addresses, site names or quoted words; the whole text is in
          the Worker's log.
        </p>
      </div>
    </header>
    <section class="table-wrap" aria-label="Background jobs" tabindex={0}>
      <table>
        <thead>
          <tr>
            <th scope="col">Job</th>
            <th scope="col">Last run</th>
            <th scope="col">
              <span class="muted">Run</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((state) => {
            const job = JOBS[state.job];
            return (
              <tr id={state.job}>
                <td>
                  <strong>{job.name}</strong>
                  <br />
                  <span class="muted">{job.does}</span>
                </td>
                <td>
                  <LastRun job={state.job} run={state.last} />
                  {error?.job === state.job ? (
                    <p class="error" role="alert">
                      {error.message}
                    </p>
                  ) : null}
                </td>
                <td>
                  {state.active ? (
                    <span class="chip" role="status">
                      {state.active.status === "running" ? "Running…" : "Queued…"}
                    </span>
                  ) : (
                    <form method="post" action={`/jobs/${state.job}/run`}>
                      <button type="submit" aria-label={`Run now: ${job.name}`}>
                        Run now
                      </button>
                    </form>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  </>
);

export const AuditPage: FC<{ page: AuditLogPage; first: boolean; error?: string }> = ({
  page,
  first,
  error,
}) => (
  <>
    <header class="head">
      <div>
        <h1>Audit log</h1>
        <p class="lede">
          What admins did, in the portal and on the test bench, newest first. Records are only ever
          added, so those from the app's old admin page stay too.
        </p>
      </div>
    </header>
    {page.entries.length ? (
      <AuditTable entries={page.entries} values />
    ) : (
      <p class="muted">Nothing here.</p>
    )}
    <p class="pager row">
      {first ? null : <a href="/audit">Newest</a>}
      {page.next ? <a href={`/audit?before=${encodeURIComponent(page.next)}`}>Older</a> : null}
    </p>
    {first ? error ? <OutsideReadForm error={error} /> : <OutsideReadForm /> : null}
  </>
);

/**
 * What the portal cannot see for itself (decisions 763 and 849): a reading of the database or
 * the saved files with Cloudflare's own tools. The admin who did it writes it down here. The form
 * takes two choices and no words, so the log holds nothing a person typed (decision 800).
 */
const OutsideReadForm: FC<{ error?: string }> = ({ error }) => (
  <form method="post" action="/audit/outside" id="outside">
    <fieldset>
      <legend>A reading outside the portal</legend>
      <p>
        The portal shows nothing of a library. Cloudflare's own tools can still read the database
        and the saved files, and nothing here sees that happen. The privacy policy allows it for two
        reasons only, and says that each time is written into this log: write it here, on the day.
      </p>
      {error ? <p class="error">{error}</p> : null}
      <div class="row">
        <label>
          What was read
          <select name="store" required>
            <option value="">Choose</option>
            {OUTSIDE_STORES.map((store) => (
              <option value={store}>{OUTSIDE_STORE_WORDS[store]}</option>
            ))}
          </select>
        </label>
        <label>
          Why
          <select name="reason" required>
            <option value="">Choose</option>
            {OUTSIDE_REASONS.map((reason) => (
              <option value={reason}>{OUTSIDE_REASON_WORDS[reason]}</option>
            ))}
          </select>
        </label>
        <button type="submit">Write it into the log</button>
      </div>
    </fieldset>
  </form>
);
