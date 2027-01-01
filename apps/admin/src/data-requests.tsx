/**
 * What members asked about the data kept about them (milestone 20, criterion 7; decision 966):
 * each request with the day it is due, and a form to answer it. An answer changes nothing by
 * itself: what was asked for is done first, by hand, and then said here. The member reads it in
 * Membership. The audit log records that a request was answered, and no word of it.
 */
import { DATA_WORDS_MAX, type DataRequestKind, type PortalDataRequest } from "@library/schema";
import type { FC } from "hono/jsx";
import { When } from "./layout";
import { MemberLink } from "./member-link";
import type { Typed } from "./route";
import { hasWritten, Written } from "./written";

/** What was asked, in a few words, and how to go about it. */
export const ASKS: Record<DataRequestKind, { name: string; how: string }> = {
  access: {
    name: "What is kept about them",
    how: "They can download almost all of it under Your data in Membership. Answer with what the archives leave out: what an admin did to the account (the audit log), and what its use cost if they ask.",
  },
  correction: {
    name: "Correct something",
    how: "They can change what they wrote themselves, and correct a page with a comment. Correct the rest, or say why it is right.",
  },
  erasure: {
    name: "Delete something",
    how: "They can delete anything in their library, and the account, themselves. What the database's history and the logs still hold is gone within 30 days.",
  },
  restriction: {
    name: "Stop using something",
    how: "Pausing the account under Members stops everything that is done with it and deletes nothing.",
  },
  objection: {
    name: "Object to a use",
    how: "Stop that use for them, or say which reason weighs more.",
  },
};

const Day: FC<{ at: number }> = ({ at }) => (
  <time class="day" datetime={new Date(at).toISOString()}>
    {new Date(at).toISOString().slice(0, 10)}
  </time>
);

/** An answer that was not taken: why, and what was written. */
interface RefusedAnswer {
  id: string;
  /** None when the admin came back from reading the answer over, to change it. */
  error?: string;
  typed: Typed;
}

const DAY = 86_400_000;
/** How many days before its last one a request is marked. */
const SOON = 7;

/** How long is left to answer, marked once it is a week or less. */
const Left: FC<{ dueAt: number; at: number }> = ({ dueAt, at }) => {
  const days = Math.ceil((dueAt - at) / DAY);
  if (days < 1) return <span class="chip failed">Overdue</span>;
  const words = days === 1 ? "1 day left" : `${days} days left`;
  return days > SOON ? <span class="muted">{words}</span> : <span class="chip">{words}</span>;
};

/** The step before an answer is sent: as the member will read it. Nothing is stored yet. */
export const SureAnswerPage: FC<{ request: PortalDataRequest; answer: string }> = ({
  request,
  answer,
}) => (
  <>
    <header class="head">
      <div>
        <h1>Send this answer?</h1>
        <p class="lede">
          It is not sent yet. An answer is sent once: after that it cannot be changed or taken back.
        </p>
      </div>
    </header>
    <div class="card">
      <h2>
        To {request.member.name}: {ASKS[request.kind].name}
      </h2>
      {request.words ? (
        <>
          <p class="muted">They wrote</p>
          <p class="shared-note">{request.words}</p>
        </>
      ) : null}
      <p class="muted">You answer</p>
      <p class="shared-note">{answer}</p>
      <form method="post" action={`/data-requests/${encodeURIComponent(request.id)}/answer`}>
        <input type="hidden" name="answer" value={answer} />
        <div class="actions">
          <button type="submit" class="primary" name="step" value="send">
            Send it
          </button>
          <button type="submit" name="step" value="change">
            Change it
          </button>
        </div>
      </form>
    </div>
  </>
);

const Waiting: FC<{
  request: PortalDataRequest;
  at: number;
  refused?: RefusedAnswer | undefined;
}> = ({ request, at, refused }) => {
  const field = `answer-${request.id}`;
  return (
    <section
      class="card workload"
      id={`request-${request.id}`}
      aria-labelledby={`asks-${request.id}`}
    >
      <h2 id={`asks-${request.id}`}>{ASKS[request.kind].name}</h2>
      <p class="muted">
        <MemberLink {...request.member} />, on <When at={request.createdAt} />. Answer by{" "}
        <Day at={request.dueAt} />. <Left dueAt={request.dueAt} at={at} />
      </p>
      {request.words ? (
        <p class="shared-note">{request.words}</p>
      ) : (
        <p class="muted">Nothing more was said.</p>
      )}
      <form method="post" action={`/data-requests/${encodeURIComponent(request.id)}/answer`}>
        <label for={field}>Your answer, for {request.member.name} to read</label>
        <textarea id={field} name="answer" rows={5} maxlength={DATA_WORDS_MAX} required>
          {refused?.typed.answer ?? ""}
        </textarea>
        <p class="muted">{ASKS[request.kind].how}</p>
        <button type="submit" class="primary">
          Read it over
        </button>
      </form>
    </section>
  );
};

export const DataRequestsPage: FC<{
  requests: PortalDataRequest[];
  at: number;
  refused?: RefusedAnswer;
}> = ({ requests, at, refused }) => {
  const waiting = requests
    .filter((request) => request.answeredAt === null)
    .sort((a, b) => a.dueAt - b.dueAt);
  const answered = requests.filter((request) => request.answeredAt !== null);
  return (
    <>
      <header class="head">
        <div>
          <h1>Data requests</h1>
          <p class="lede">
            What members asked about the data kept about them. The law gives a month to answer. Do
            what is asked first, then say so here: the member reads your answer in Membership. When
            you refuse, say why, and that they can complain to a data protection authority. A
            request that needs more time is answered within the month with the reason and a new day,
            two months later at most.
          </p>
        </div>
      </header>
      {refused?.error ? (
        <p class="error" role="alert">
          {refused.error}
        </p>
      ) : null}
      {refused && hasWritten(refused.typed) && !waiting.some(({ id }) => id === refused.id) ? (
        <section class="card workload" aria-labelledby="written">
          <h2 id="written">What you wrote</h2>
          <p class="muted">It was not sent and is kept nowhere. Copy it if you still need it.</p>
          <Written typed={refused.typed} />
        </section>
      ) : null}
      {waiting.length ? (
        waiting.map((request) => (
          <Waiting
            request={request}
            at={at}
            refused={refused?.id === request.id ? refused : undefined}
          />
        ))
      ) : (
        <p class="muted">No request waits.</p>
      )}
      {answered.length ? (
        <section aria-labelledby="answered">
          <h2 id="answered">Answered</h2>
          <p class="muted">A request is deleted a year after its answer.</p>
          <section class="table-wrap" aria-label="Answered requests" tabindex={0}>
            <table class="stacked">
              <thead>
                <tr>
                  <th scope="col">Answered</th>
                  <th scope="col">Member</th>
                  <th scope="col">Asked for</th>
                  <th scope="col">In their words</th>
                  <th scope="col">Your answer</th>
                </tr>
              </thead>
              <tbody>
                {answered.map((request) => (
                  <tr id={`request-${request.id}`}>
                    <td>
                      <Day at={request.answeredAt ?? 0} />
                    </td>
                    <td data-label="Member">
                      <MemberLink {...request.member} />
                    </td>
                    <td data-label="Asked for">{ASKS[request.kind].name}</td>
                    <td class="shared-note" data-label="In their words">
                      {request.words || <span class="muted">Nothing more</span>}
                    </td>
                    <td class="shared-note" data-label="Your answer">
                      {request.answer}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </section>
      ) : null}
    </>
  );
};
