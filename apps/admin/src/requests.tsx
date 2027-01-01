/** Requests: who asked for an invitation on the homepage, and the answer to each. */
import {
  type CreatedInvite,
  type InvitedAddress,
  type InviteRequest,
  type InviteRequests,
  REQUEST_DAYS,
} from "@library/schema";
import type { Child, FC } from "hono/jsx";
import { InvitedList } from "./invited";
import { Day, When } from "./layout";

/** What is already known of a request's address, which decides whether it can be approved. */
function requestKnown(request: InviteRequest): Child {
  if (request.known === "member") return <span class="chip">Already a member</span>;
  if (request.known === "invited") return <span class="chip">Has an open invite</span>;
  return null;
}

/** How long a request has waited, in whole days. */
function waited(since: number, at: number): string {
  const days = Math.floor((at - since) / 86_400_000);
  return days < 1 ? "Less than a day" : days === 1 ? "1 day" : `${days} days`;
}

/** The form the ticks of the list belong to. It stands under the list, which holds other forms. */
const TICKED = "ticked";

/** The step before requests are deleted: which ones, and the button. Nothing is deleted yet. */
export const DeclineRequestsPage: FC<{ requests: InviteRequest[] }> = ({ requests }) => (
  <>
    <header class="head">
      <div>
        <h1>{requests.length === 1 ? "Decline this request?" : "Decline these requests?"}</h1>
        <p class="lede">
          Nothing is declined yet. Declining deletes the address and what was written, for good, and
          sends nothing.
        </p>
      </div>
    </header>
    <div class="card">
      <ul class="outcomes">
        {requests.map((request) => (
          <li>
            <strong>{request.email}</strong>
            {request.words ? `: ${request.words}` : null}
          </li>
        ))}
      </ul>
      <form method="post" action="/requests/decline">
        {requests.map(({ id }) => (
          <input type="hidden" name="id" value={id} />
        ))}
        <div class="actions">
          <button type="submit" class="danger">
            {requests.length === 1 ? "Decline it" : `Decline ${requests.length} requests`}
          </button>
          <a class="button" href="/requests">
            {requests.length === 1 ? "Keep it" : "Keep them"}
          </a>
        </div>
      </form>
    </div>
  </>
);

export const RequestsPage: FC<{
  requests: InviteRequests;
  at: number;
  created?: CreatedInvite;
  /** What became of several that were approved together, and how many were gone. */
  approved?: { invited: InvitedAddress[]; gone: number };
  error?: string;
}> = ({ requests, at, created, approved, error }) => (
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
    {approved ? <InvitedList {...approved} /> : null}
    {error ? (
      <p class="error" role="alert">
        {error}
      </p>
    ) : null}
    {requests.waiting.length ? (
      <section class="table-wrap" aria-label="Requests for an invitation" tabindex={0}>
        <table class="stacked">
          <thead>
            <tr>
              <th scope="col">Address</th>
              <th scope="col">What they wrote</th>
              <th scope="col">Waits</th>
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
                  {requests.waiting.length > 1 ? (
                    <label class="tick">
                      <input type="checkbox" name="id" value={request.id} form={TICKED} />{" "}
                      <span>{request.email}</span>
                    </label>
                  ) : (
                    request.email
                  )}{" "}
                  {requestKnown(request)}
                </td>
                <td data-label="What they wrote">
                  {request.words ?? <span class="muted">Nothing</span>}
                </td>
                <td data-label="Waits">
                  {waited(request.createdAt, at)}
                  <span class="muted">
                    , since <When at={request.createdAt} />
                  </span>
                </td>
                <td data-label="Deleted on">
                  <Day at={request.expiresAt} />
                </td>
                <td class="actions-cell">
                  <div class="actions">
                    {request.known ? null : (
                      <form
                        method="post"
                        action={`/requests/${encodeURIComponent(request.id)}/approve`}
                      >
                        <button
                          type="submit"
                          class="primary"
                          aria-label={`Approve: ${request.email}`}
                        >
                          Approve
                        </button>
                      </form>
                    )}
                    <a
                      class="quiet"
                      href={`/requests/decline?id=${encodeURIComponent(request.id)}`}
                      aria-label={`Decline: ${request.email}`}
                    >
                      Decline
                    </a>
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
    {requests.waiting.length > 1 ? (
      <form method="post" action="/requests/approve" id={TICKED}>
        <div class="actions">
          <button type="submit">Approve the ticked ones</button>
          <button type="submit" formmethod="get" formaction="/requests/decline">
            Decline the ticked ones
          </button>
        </div>
      </form>
    ) : null}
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
