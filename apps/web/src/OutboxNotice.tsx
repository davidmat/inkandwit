/**
 * The outbox in the app (epic #131 part 4, decision 484): who it belongs to, when it is sent, the
 * notice for changes the API refused, and the question at sign-out while changes wait.
 */

import { heard } from "@library/i18n";
import { useEffect, useRef, useState } from "react";
import { Status } from "./announce";
import type { Api } from "./api";
import { keptDrafts } from "./draft-words";
import { Icon } from "./Icon";
import { Dialog } from "./Layout";
import {
  clearRefused,
  OUTBOX_CHANGED,
  OUTBOX_SENT,
  type Refused,
  refusedList,
  waiting,
  waitingHere,
} from "./outbox";
import { listenForSent } from "./outbox-api";

let listening = false;

/** Sends the outbox when the app starts, the network returns and the app comes to the front. */
export function useOutbox(api: Api, user: string | null) {
  const outbox = api.outbox;
  useEffect(() => {
    if (!outbox || !user) return;
    void outbox.signedIn(user);
    if (!listening) {
      listening = true;
      listenForSent();
    }
    const send = () => void outbox.send();
    const front = () => {
      if (document.visibilityState === "visible") send();
    };
    window.addEventListener("online", send);
    document.addEventListener("visibilitychange", front);
    return () => {
      window.removeEventListener("online", send);
      document.removeEventListener("visibilitychange", front);
    };
  }, [outbox, user]);
}

/** Calls `read` now and whenever the outbox changes or was sent. */
function useOutboxValue<T>(read: () => Promise<T>, initial: T, user: string | null): T {
  const [value, setValue] = useState(initial);
  const reader = useRef(read);
  reader.current = read;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again for another user
  useEffect(() => {
    let live = true;
    const load = () =>
      void reader.current().then(
        (next) => live && setValue(next),
        () => {},
      );
    load();
    window.addEventListener(OUTBOX_CHANGED, load);
    window.addEventListener(OUTBOX_SENT, load);
    return () => {
      live = false;
      window.removeEventListener(OUTBOX_CHANGED, load);
      window.removeEventListener(OUTBOX_SENT, load);
    };
  }, [user]);
  return value;
}

/**
 * "2 changes could not be applied", with what they were, until the owner closes it. It is a card
 * of the one place for notices (`Notices.tsx`, decision 827).
 */
export function OutboxNotice({ api, user }: { api: Api; user: string | null }) {
  const refused = useOutboxValue<Refused[]>(
    () => (api.outbox && user ? refusedList(user) : Promise.resolve([])),
    [],
    user,
  );
  if (!user || refused.length === 0) return null;
  const count = refused.length;
  return (
    <div className="notice-card outbox-notice">
      <div>
        <strong>
          {count === 1 ? "1 change could not be applied" : `${count} changes could not be applied`}
        </strong>
        <ul>
          {refused.map((item) => (
            <li key={item.id}>
              {item.label}: {heard(item.error ?? "")}
            </li>
          ))}
        </ul>
      </div>
      <button
        type="button"
        className="icon-button notice-close"
        aria-label="Close the notice"
        onClick={() => void clearRefused(user)}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

/** How many changes wait to be sent, the words of each draft among them (decision 1540). */
export function useWaitingCount(api: Api, user: string | null): number {
  return useOutboxValue(
    async () =>
      user ? (api.outbox ? (await waiting(user)).length : 0) + keptDrafts(user).length : 0,
    0,
    user,
  );
}

/** How long a change may be on its way before the shell says that it waits. */
export const SAID_AFTER_MS = 3_000;

/**
 * The count the shell shows (#958): without a network at once, and with one only when changes have
 * waited for a moment, since every change passes through the outbox.
 */
export function useSaidWaiting(api: Api, user: string | null, online: boolean): number {
  const count = useWaitingCount(api, user);
  const any = count > 0;
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (!any) return;
    const timer = setTimeout(() => setLate(true), SAID_AFTER_MS);
    return () => clearTimeout(timer);
  }, [any]);
  return online && !late ? 0 : count;
}

export const changesWait = (count: number) =>
  count === 1 ? "1 change waits to be sent" : `${count} changes wait to be sent`;

/**
 * On the sign-in card of a device that holds changes: that they are there, without saying whose.
 * They go when the member who made them signs in, and are removed when somebody else does
 * (decision 484).
 */
export function WaitingHere({ api }: { api: Api }) {
  const count = useOutboxValue(() => (api.outbox ? waitingHere() : Promise.resolve(0)), 0, null);
  if (!count) return null;
  return (
    <Status className="muted">
      {changesWait(count)} from this device. {count === 1 ? "It is" : "They are"} sent once the
      member who made {count === 1 ? "it" : "them"} signs in.
    </Status>
  );
}

/**
 * Asked at sign-out while changes wait (decision 484): send them now when there is a network,
 * else stay signed in, or discard them and sign out.
 */
export function SignOutCheck({
  count,
  online,
  onSend,
  onStay,
  onDiscard,
}: {
  count: number;
  online: boolean;
  onSend: () => void;
  onStay: () => void;
  onDiscard: () => void;
}) {
  return (
    <Dialog
      title={count === 1 ? "1 change has not been sent" : `${count} changes have not been sent`}
      onClose={onStay}
    >
      <p>
        {online
          ? "Send them now, then sign out, or discard them."
          : "You are offline. Stay signed in to send them when the network is back, or discard them."}
      </p>
      <div className="dialog-actions">
        {online ? (
          <button type="button" className="primary" onClick={onSend}>
            Send and sign out
          </button>
        ) : (
          <button type="button" className="primary" onClick={onStay}>
            Stay signed in
          </button>
        )}
        <button type="button" className="danger" onClick={onDiscard}>
          Discard and sign out
        </button>
      </div>
    </Dialog>
  );
}
