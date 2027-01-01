/** Requests: who asked for an invitation on the homepage, and the answer to each. */
import {
  type CreatedInvite,
  type InviteRequest,
  type InviteRequests,
  REQUEST_DAYS,
} from "@library/schema";
import type { Child, FC } from "hono/jsx";
import { Day, When } from "./layout";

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
