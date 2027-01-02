/**
 * Messages (#760, decision 1568): what the admin tells every member at once, shown in the app
 * until each puts it away. A message is read over before it goes, goes once a day at most, and can
 * be taken back, after which the next may go at once. The audit log has that one went, to how many accounts, and no word of it.
 */
import {
  ANNOUNCEMENT_DAYS,
  ANNOUNCEMENT_TITLE_MAX,
  ANNOUNCEMENT_WORDS_MAX,
  type PortalAnnouncements,
} from "@library/schema";
import type { FC } from "hono/jsx";
import { When } from "./layout";
import type { Typed } from "./route";

const accounts = (n: number) => (n === 1 ? "1 account" : `${n} accounts`);

export const MessagesPage: FC<{
  messages: PortalAnnouncements;
  error?: string;
  typed?: Typed;
}> = ({ messages, error, typed }) => (
  <>
    <header class="head">
      <div>
        <h1>Messages</h1>
        <p class="lede">
          Tell every member something: that the app will be away, that a fault lost some saves, that
          the privacy policy changed. It stands at the top of the web app until the member puts it
          away, for {ANNOUNCEMENT_DAYS} days at most. Nothing is e-mailed. Whoever joins later does
          not see it, and a paused account finds it when it is back.
        </p>
      </div>
    </header>
    {error ? (
      <p class="error" role="alert">
        {error}
      </p>
    ) : null}
    <form method="post" action="/messages" id="new">
      <fieldset>
        <legend>New message</legend>
        {messages.nextAt === null ? null : (
          <p>
            <strong>One went in the last day.</strong> Members get one a day at most: the next can
            go after <When at={messages.nextAt} />, or at once when you take that one back.
          </p>
        )}
        <div class="row">
          <label>
            Title
            <input
              type="text"
              name="title"
              maxlength={ANNOUNCEMENT_TITLE_MAX}
              autocomplete="off"
              value={typed?.title ?? ""}
              required
            />
          </label>
        </div>
        <label>
          Message, in plain text
          <textarea name="words" rows={6} maxlength={ANNOUNCEMENT_WORDS_MAX} required>
            {typed?.words ?? ""}
          </textarea>
        </label>
        <button type="submit" class="primary">
          Read it over
        </button>
      </fieldset>
    </form>
    {messages.sent.length ? (
      <section aria-labelledby="sent">
        <h2 id="sent">Sent</h2>
        {messages.sent.map((message) => (
          <section class="card" id={`message-${message.id}`}>
            {message.withdrawnAt === null ? (
              <>
                <h3>{message.title}</h3>
                <p class="shared-note">{message.words}</p>
                <p class="muted">
                  Sent <When at={message.createdAt} />
                </p>
                <form method="post" action={`/messages/${encodeURIComponent(message.id)}/withdraw`}>
                  <button
                    type="submit"
                    class="danger"
                    aria-label={`Take it back: ${message.title}`}
                  >
                    Take it back
                  </button>
                </form>
              </>
            ) : (
              <p class="muted">
                A message sent <When at={message.createdAt} /> was taken back{" "}
                <When at={message.withdrawnAt} />. Its words are gone.
              </p>
            )}
          </section>
        ))}
      </section>
    ) : (
      <p class="muted">No message was sent in the last {ANNOUNCEMENT_DAYS} days.</p>
    )}
  </>
);

/** The step before a message goes: as the members will read it. Nothing is stored yet. */
export const SureMessagePage: FC<{ title: string; words: string; members: number }> = ({
  title,
  words,
  members,
}) => (
  <>
    <header class="head">
      <div>
        <h1>Send this message?</h1>
        <p class="lede">
          It is not sent yet. {accounts(members)} will see it. It cannot be changed afterwards, only
          taken back. Unless it is, another can go a day later at the soonest.
        </p>
      </div>
    </header>
    <div class="card">
      <h2>{title}</h2>
      <p class="shared-note">{words}</p>
      <form method="post" action="/messages">
        <input type="hidden" name="title" value={title} />
        <input type="hidden" name="words" value={words} />
        <div class="actions">
          <button type="submit" class="primary" name="step" value="send">
            Send it to {accounts(members)}
          </button>
          <button type="submit" name="step" value="change">
            Change it
          </button>
        </div>
      </form>
    </div>
  </>
);
