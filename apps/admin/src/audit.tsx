/** The audit log: what admins did, and a reading outside the portal written down by hand. */
import {
  type AuditEntry,
  type AuditPage as AuditLogPage,
  OUTSIDE_REASONS,
  OUTSIDE_STORES,
} from "@library/schema";
import type { FC } from "hono/jsx";
import { Change } from "./changes";
import { When } from "./layout";
import { MemberLink } from "./member-link";
import type { Typed } from "./route";
import {
  FEATURES,
  INTEGRATION_WORDS,
  JOBS,
  OUTSIDE_REASON_WORDS,
  OUTSIDE_STORE_WORDS,
} from "./words";

/** Every action of the log, in the page's words. docs/admin-portal.md says when each is written. */
export const ACTIONS: Record<string, string> = {
  "portal.sign-in": "Signed in to the portal",
  "portal.sign-out": "Signed out of the portal",
  "model.set": "Chose a model",
  "model.reset": "Returned a model to its default",
  "reembed.restart": "Started re-embedding again",
  "websearch.try": "Tried a web search",
  "invite.create": "Made an invite",
  "invite.unsent": "Was shown an invite's link, its message not taken",
  "invite.resend": "Sent an invite again",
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
  "message.send": "Sent a message to every member",
  "message.withdraw": "Took back a message to every member",
  "data.answer": "Answered what a member asked about their data",
  "feed.change": "Changed a feed made from a page",
  "feed.repair": "Had a model write a feed's recipe again",
  "feed.pause": "Paused or resumed a feed made from a page",
  "feed.run": "Read the page of a feed",
  "feed.remove": "Deleted a feed made from a page",
  "feed.unanswered": "The feeds did not answer that change, which may not have been made",
  "statistics.download": "Downloaded the days of Statistics",
  "shared.remove": "Removed the shared work made from a page",
  "shared.allow": "Let a page's work be shared again",
  "shared.repeat": "Told shared work again which pages were removed",
  "shared.unanswered": "Shared work did not answer that change, which may not have been made",
  "report.read": "Opened a page a member shared",
  "report.done": "Answered a page a member shared, which ended the share",
  "report.copy": "Downloaded the saved copy of a shared page",
  "outside.read": "Read a library's data outside the portal",
};
const VIA: Record<AuditEntry["via"], string> = {
  portal: "Portal",
  // The web app's admin page is gone (decision 871); its records stay, as every record does.
  app: "App's old admin page",
  bench: "Test bench",
};

/** What the log calls a model's use, a job, a service or a store, in the portal's words. */
const NAMED: Record<string, Record<string, string | { name: string }>> = {
  "model.set": FEATURES,
  "model.reset": FEATURES,
  "job.run": JOBS,
  "integration.set": INTEGRATION_WORDS,
  "outside.read": OUTSIDE_STORE_WORDS,
};
function subjectWords({ action, subject }: AuditEntry): string {
  const list = NAMED[action];
  if (!subject || !list || !Object.hasOwn(list, subject)) return subject ?? "";
  const words = list[subject];
  return typeof words === "string" ? words : (words?.name ?? subject);
}

/** What a record is about: an account by the name it has now, or what it was done to. */
const About: FC<{ entry: AuditEntry }> = ({ entry }) => {
  // An API from before the log named accounts answers without `about`.
  if (!entry.about) return <>{subjectWords(entry)}</>;
  const { id, name } = entry.about;
  return name === null ? (
    <span class="muted">An account that was deleted</span>
  ) : (
    <MemberLink id={id} name={name} />
  );
};

export const AuditTable: FC<{ entries: AuditEntry[]; values?: boolean }> = ({
  entries,
  values,
}) => (
  <section class="table-wrap" aria-label="The audit log" tabindex={0}>
    <table class="stacked">
      <thead>
        <tr>
          <th scope="col">When</th>
          <th scope="col">Admin</th>
          <th scope="col">From</th>
          <th scope="col">What</th>
          <th scope="col">On</th>
          {values ? <th scope="col">Change</th> : null}
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => (
          <tr>
            <td>
              <When at={entry.at} />
            </td>
            <td data-label="Admin">
              <MemberLink id={entry.adminId} name={entry.adminName} />
            </td>
            <td data-label="From">{VIA[entry.via]}</td>
            <td data-label="What">{ACTIONS[entry.action] ?? entry.action}</td>
            <td data-label="On">
              <About entry={entry} />
            </td>
            {values ? (
              <td data-label="Change">
                <Change entry={entry} />
              </td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
  </section>
);

/** What the log is narrowed to, as the address says it: a day is `YYYY-MM-DD`. */
export const NARROWED = ["action", "admin", "subject", "from", "to"] as const;
export type Narrowed = Partial<Record<(typeof NARROWED)[number], string>>;

export function auditHref(narrowed: Narrowed, before?: string | null): string {
  const query = new URLSearchParams([
    ...NARROWED.flatMap((name) => (narrowed[name] ? [[name, narrowed[name]]] : [])),
    ...(before ? [["before", before]] : []),
  ]).toString();
  return query ? `/audit?${query}` : "/audit";
}

const NarrowForm: FC<{ page: AuditLogPage; narrowed: Narrowed }> = ({ page, narrowed }) => (
  <search aria-label="Narrow the audit log">
    <form method="get" action="/audit">
      <div class="row">
        <label>
          What was done
          <select name="action">
            <option value="">Anything</option>
            {Object.entries(ACTIONS).map(([action, words]) => (
              <option value={action} selected={narrowed.action === action}>
                {words}
              </option>
            ))}
          </select>
        </label>
        <label>
          Admin
          <select name="admin">
            <option value="">Anyone</option>
            {page.admins.map(({ id, name }) => (
              <option value={id} selected={narrowed.admin === id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          The id of an account, a setting or a feed
          <input
            type="text"
            name="subject"
            autocomplete="off"
            maxlength={200}
            value={narrowed.subject ?? ""}
          />
        </label>
        <label>
          From
          <input type="date" name="from" value={narrowed.from ?? ""} />
        </label>
        <label>
          Up to and with
          <input type="date" name="to" value={narrowed.to ?? ""} />
        </label>
        <button type="submit">Show</button>
        {Object.keys(narrowed).length ? <a href="/audit">Show the whole log</a> : null}
      </div>
    </form>
  </search>
);

export const AuditPage: FC<{
  page: AuditLogPage;
  narrowed?: Narrowed;
  first: boolean;
  refused?: { error: string; typed: Typed };
}> = ({ page, narrowed = {}, first, refused }) => (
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
    <NarrowForm page={page} narrowed={narrowed} />
    {page.entries.length ? (
      <AuditTable entries={page.entries} values />
    ) : (
      <p class="muted">Nothing here.</p>
    )}
    <p class="pager row">
      {first ? null : <a href={auditHref(narrowed)}>Newest</a>}
      {page.next ? <a href={auditHref(narrowed, page.next)}>Older</a> : null}
    </p>
    {first && !Object.keys(narrowed).length ? <OutsideReadForm refused={refused} /> : null}
  </>
);

/**
 * What the portal cannot see for itself (decisions 763 and 849): a reading of the database or
 * the saved files with Cloudflare's own tools. The admin who did it writes it down here. The form
 * takes two choices and no words, so the log holds nothing a person typed (decision 800).
 */
const OutsideReadForm: FC<{ refused?: { error: string; typed: Typed } | undefined }> = ({
  refused,
}) => (
  <form method="post" action="/audit/outside" id="outside">
    <fieldset>
      <legend>A reading outside the portal</legend>
      <p>
        The portal shows nothing of a library. Cloudflare's own tools can still read the database
        and the saved files, and nothing here sees that happen. The privacy policy allows it for two
        reasons only, and says that each time is written into this log: write it here, on the day.
      </p>
      {refused ? (
        <p class="error" role="alert">
          {refused.error}
        </p>
      ) : null}
      <div class="row">
        <label>
          What was read
          <select name="store" required>
            <option value="">Choose</option>
            {OUTSIDE_STORES.map((store) => (
              <option value={store} selected={refused?.typed.store === store}>
                {OUTSIDE_STORE_WORDS[store]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Why
          <select name="reason" required>
            <option value="">Choose</option>
            {OUTSIDE_REASONS.map((reason) => (
              <option value={reason} selected={refused?.typed.reason === reason}>
                {OUTSIDE_REASON_WORDS[reason]}
              </option>
            ))}
          </select>
        </label>
        <button type="submit">Write it into the log</button>
      </div>
    </fieldset>
  </form>
);
