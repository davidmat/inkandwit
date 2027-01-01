/** The Overview: what is wrong or waits for the admin, and how many of each thing there are. */
import type { PortalOverview } from "@library/schema";
import type { FC } from "hono/jsx";
import { AuditTable } from "./audit";
import { Needs } from "./needs";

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
    <Needs overview={overview} />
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
      {overview.dataRequests?.waiting ? (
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
        <a class="alone" href="/audit">
          The whole log
        </a>
      </p>
    </section>
  </>
);
