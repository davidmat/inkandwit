import type { Announcement } from "@library/schema";
import { useEffect, useState } from "react";
import type { Api } from "./api";
import { Time } from "./when";

/** The message's words, with a web address in them as a link. The words are the admin's own. */
const withLinks = (words: string) =>
  words.split(/(https:\/\/\S+[^\s.,;:!?)])/).map((part, at) =>
    at % 2 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed text never move
      <a key={at} href={part}>
        {part}
      </a>
    ) : (
      part
    ),
  );

/**
 * A message from the admin to every member (#760), at the top of whatever page is open until the
 * member puts it away, on every device at once. It is asked for once, when the app opens, and an
 * answer that does not come shows nothing: the message is there the next time.
 */
export function Message({ api }: { api: Api }) {
  const [message, setMessage] = useState<Announcement | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.announcement().then(
      (found) => {
        if (!cancelled) setMessage(found);
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [api]);

  if (!message) return null;
  const putAway = () => {
    setMessage(null);
    // Not taken (the device is offline): it is shown again when the app next opens.
    api.putAnnouncementAway(message.id).then(setMessage, () => {});
  };
  return (
    <section className="admin-message" aria-label="A message from the admin">
      <div>
        <p>
          <strong>{message.title}</strong>
        </p>
        <p>{withLinks(message.words)}</p>
        <p className="muted">
          From the admin, <Time at={message.createdAt} />
        </p>
      </div>
      <button type="button" className="small" onClick={putAway}>
        Got it
      </button>
    </section>
  );
}
