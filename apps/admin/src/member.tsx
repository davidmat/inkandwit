/**
 * One account (#752; docs/admin-portal.md): all the portal knows of it in one place, where a
 * question from a member begins. Nothing here is new and nothing is from the library: a page it
 * shared and a question about its data are links to where they are read.
 */
import { ALLOWANCE_MAX_EUR, type PortalMemberDetail } from "@library/schema";
import type { FC } from "hono/jsx";
import { AuditTable } from "./audit";
import { ASKS } from "./data-requests";
import { LEVEL } from "./fair-use";
import { EUROS, size } from "./format";
import { Day, When } from "./layout";
import { MemberLink } from "./member-link";
import { MemberInvites, memberActions, memberEmail, memberState, memberWays } from "./members";
import type { Typed } from "./route";
import { hasWritten, Written } from "./written";

const MONTH = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

const PLACES: Record<PortalMemberDetail["library"]["place"], string> = {
  shared: "In the shared database",
  moving: "On its way to a store of its own",
  own: "In a store of its own",
};

export const NoMemberPage: FC<{ typed?: Typed }> = ({ typed }) => (
  <>
    <header class="head">
      <div>
        <h1>No such account</h1>
        <p class="lede">There is no account at this address. One that was deleted leaves none.</p>
      </div>
    </header>
    {typed && hasWritten(typed) ? <Written typed={typed} /> : null}
    <p>
      <a href="/members">All members</a>
    </p>
  </>
);

export const MemberPage: FC<{
  detail: PortalMemberDetail;
  at: number;
  error?: string;
  /** What was typed into one of the two boxes and refused. */
  typed?: Typed;
}> = ({ detail, at, error, typed }) => {
  const { member, came, fairUse, library, reports, dataRequests, audit } = detail;
  return (
    <>
      <header class="head">
        <div>
          <h1>{member.name}</h1>
          <p class="lede">
            {member.admin ? "An admin's account" : "An account"}, as the portal knows it. Nothing of
            its library is here.
          </p>
        </div>
      </header>
      {error ? (
        <p class="error" role="alert">
          {error}
        </p>
      ) : null}
      <section class="card workload" aria-labelledby="account">
        <h2 id="account">Account</h2>
        <dl class="facts">
          <dt>Now</dt>
          <dd>{memberState(member)}</dd>
          <dt>E-mail address</dt>
          <dd>{memberEmail(member)}</dd>
          <dt>Joined</dt>
          <dd>
            <Day at={member.joinedAt} />
            {came.by === "sign-up" ? (
              ", by signing up"
            ) : came.from ? (
              <>
                , invited by <MemberLink {...came.from} />
              </>
            ) : null}
          </dd>
          <dt>Signs in with</dt>
          <dd>{memberWays(member)}</dd>
          <dt>Last signed in</dt>
          <dd>
            {member.lastSignInAt === null ? "No session now" : <When at={member.lastSignInAt} />}
          </dd>
          <dt>Id</dt>
          <dd>
            <code>{member.id}</code>
          </dd>
        </dl>
        {memberActions(member, at, "account")}
      </section>

      <section class="card workload" aria-labelledby="use">
        <h2 id="use">Use in {MONTH.format(detail.monthStart)}</h2>
        <dl class="facts">
          <dt>Spent</dt>
          <dd>
            {EUROS.format(fairUse.spentEur)} of {EUROS.format(fairUse.allowanceEur)}
          </dd>
          <dt>Now</dt>
          <dd>
            {fairUse.level === "normal" ? (
              LEVEL.normal
            ) : (
              <span class="chip">{LEVEL[fairUse.level]}</span>
            )}
          </dd>
          <dt>Kept in files</dt>
          <dd>
            {fairUse.storedBytes === null ? "Not measured yet" : size(fairUse.storedBytes)}{" "}
            {fairUse.full ? <span class="chip">No room for more files</span> : null}
          </dd>
          <dt>Invitations</dt>
          <dd>
            {detail.invitesHeld} used or still open
            <MemberInvites member={member} place="account" typed={typed?.left} />
          </dd>
        </dl>
        {member.state === "leaving" ? null : (
          <form
            class="inline"
            method="post"
            action={`/fair-use/${encodeURIComponent(member.id)}/allowance`}
          >
            <input type="hidden" name="on" value="account" />
            <label>
              Allowance a month, in euros{" "}
              <input
                type="number"
                name="eur"
                min="0"
                max={ALLOWANCE_MAX_EUR}
                step="0.01"
                value={typed?.eur ?? fairUse.allowanceEur}
                required
              />
            </label>
            <button type="submit">Set the allowance</button>
          </form>
        )}
      </section>

      <section class="card workload" aria-labelledby="library">
        <h2 id="library">Library</h2>
        <p>
          {PLACES[library.place]}
          {library.moveAskedAt === null ? null : (
            <>
              , asked for on <When at={library.moveAskedAt} />
            </>
          )}
          .
        </p>
      </section>

      <section class="card workload" aria-labelledby="open">
        <h2 id="open">Open now</h2>
        {reports.length || dataRequests.length ? (
          <ul>
            {dataRequests.map((request) => (
              <li>
                <a href={`/data-requests#request-${encodeURIComponent(request.id)}`}>
                  A question about its data: {ASKS[request.kind].name}
                </a>
                , to answer by <Day at={request.dueAt} />{" "}
                {request.overdue ? <span class="chip failed">Overdue</span> : null}
              </li>
            ))}
            {reports.map((report) => (
              <li>
                <a href={`/reports/${encodeURIComponent(report.id)}`}>
                  A page it shared on <Day at={report.createdAt} />
                </a>
                {report.openedAt === null ? ", not opened yet" : null}
              </li>
            ))}
          </ul>
        ) : (
          <p class="muted">No page it shared, and nothing it asked about its data.</p>
        )}
      </section>

      <h2>What admins did to it</h2>
      {audit.length ? <AuditTable entries={audit} values /> : <p class="muted">Nothing yet.</p>}
      <p class="pager row">
        <a href={`/audit?subject=${encodeURIComponent(member.id)}`}>All of it in the audit log</a>
        <a href="/members">All members</a>
      </p>
    </>
  );
};
