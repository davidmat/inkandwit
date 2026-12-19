/**
 * A member's invitations (milestone 19, criterion 7; docs/accounts.md), in Membership. Membership
 * is by invitation, and every member has a few to give: each is e-mailed to its address, works
 * once and stays open for 14 days. One that expires or is withdrawn comes back.
 */
import { INVITE_DAYS, type MyInvite, type MyInvites } from "@library/schema";
import { type FormEvent, useEffect, useState } from "react";
import type { Api } from "./api";

const day = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

function stateOf(invite: MyInvite): string {
  if (invite.state === "open") return `Open until ${day(invite.expiresAt)}`;
  if (invite.state === "used") return "Joined";
  return invite.state === "expired" ? "Expired, and back with you" : "Withdrawn, and back with you";
}

export function InvitationsSection({ api }: { api: Api }) {
  const [mine, setMine] = useState<MyInvites | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.myInvites().then(setMine, (e: Error) => setError(e.message));
  }, [api]);

  async function act(change: () => Promise<MyInvites>, sent: string | null) {
    setError(null);
    setSentTo(null);
    setBusy(true);
    try {
      setMine(await change());
      setSentTo(sent);
      if (sent) setTyped("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function send(event: FormEvent) {
    event.preventDefault();
    const email = typed.trim();
    void act(() => api.sendInvite(email), email);
  }

  return (
    <section aria-labelledby="invitations" id="invitations-section" className="settings-section">
      <h2 id="invitations">Invitations</h2>
      <p className="muted">
        Membership is by invitation. An invitation is e-mailed to the address you give, with your
        name. It works once and stays open for {INVITE_DAYS} days; one that expires, or that you
        withdraw, comes back to you.
      </p>
      {mine ? (
        <p className="invitations-left">
          {mine.left === 0
            ? "You have no invitations left."
            : `You have ${mine.left} ${mine.left === 1 ? "invitation" : "invitations"} left.`}
        </p>
      ) : null}
      {mine && mine.left > 0 ? (
        <form className="inline-form settings-add labelled" onSubmit={send}>
          <label>
            E-mail address of the person you invite
            <input
              type="email"
              value={typed}
              maxLength={254}
              autoComplete="off"
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          <button type="submit" disabled={busy || !typed.trim()}>
            Send invitation
          </button>
        </form>
      ) : null}
      {sentTo ? <p role="status">An invitation is on its way to {sentTo}.</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {mine?.invites.length ? (
        <ul className="invitation-rows" aria-label="Invitations you sent">
          {mine.invites.map((invite) => (
            <li key={invite.id} className="invitation-row">
              <strong className="grow">{invite.email}</strong>
              <span className="muted">{stateOf(invite)}</span>
              {invite.state === "open" ? (
                <button
                  type="button"
                  className="quiet-action"
                  disabled={busy}
                  aria-label={`Withdraw the invitation to ${invite.email}`}
                  onClick={() => void act(() => api.withdrawInvite(invite.id), null)}
                >
                  Withdraw
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
