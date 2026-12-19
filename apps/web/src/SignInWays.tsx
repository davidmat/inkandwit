/**
 * Ways to sign in (milestone 19, criterion 9; docs/accounts.md), in Membership: the account's
 * passkeys. One more can be made, and one removed while another remains. Either needs a passkey
 * that checked who is using it (a fingerprint, a face or a PIN) in the last ten minutes, so
 * without one the passkey is asked for first, as for the e-mail address.
 */
import type { AccountEmail, Me, Passkey, SignInWays } from "@library/schema";
import { useEffect, useRef, useState } from "react";
import { type Api, ApiError } from "./api";

const day = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

/** Where a passkey is kept and when it last signed in, in words. */
function about(passkey: Passkey): string {
  const kept = passkey.synced ? "In a passkey manager" : "On one device";
  return `${kept}, ${passkey.lastUsedAt ? `last used on ${day(passkey.lastUsedAt)}` : "not used yet"}`;
}

/** What losing every passkey would mean for this account, in one line. */
function wayBack(me: Me | null, email: AccountEmail | null): string | null {
  if (!me || !email) return null;
  if (me.admin)
    return "The admin's account opens the admin portal, so no link by e-mail gets you back into it. Keep a second passkey.";
  if (email.email && email.verified)
    return `If you lose every passkey, a link sent to ${email.email} gets you back in: choose "Lost your passkey?" where you sign in.`;
  return "Your account has no confirmed e-mail address, so nothing gets you back in if you lose every passkey. Confirm one under E-mail address.";
}

export function SignInWaysSection({
  api,
  reload = () => window.location.reload(),
}: {
  api: Api;
  reload?: () => void;
}) {
  const [me, setMe] = useState<Me | null>(null);
  const [email, setEmail] = useState<AccountEmail | null>(null);
  const [ways, setWays] = useState<SignInWays | null>(null);
  // The passkey whose removal is being asked about.
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The keyboard follows the question: to "Keep it" when asked, back to "Remove" when kept.
  const list = useRef<HTMLUListElement>(null);
  const asked = useRef<string | null>(null);
  useEffect(() => {
    const row = (id: string) => list.current?.querySelector(`[data-passkey="${CSS.escape(id)}"]`);
    if (asking) row(asking)?.querySelector<HTMLElement>("[data-keep]")?.focus();
    else if (asked.current) row(asked.current)?.querySelector<HTMLElement>("button")?.focus();
    asked.current = asking;
  }, [asking]);
  useEffect(() => {
    api.me().then(setMe, () => {});
    api.accountEmail().then(setEmail, () => {});
    api.signInWays().then(setWays, (e: Error) => setError(e.message));
  }, [api]);

  /** Makes a change; without a passkey check in the last ten minutes, after the passkey. */
  async function checked(change: () => Promise<SignInWays>): Promise<SignInWays | null> {
    try {
      return await change();
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 403) throw e;
    }
    // The passkey must check who is using it: one that only shows someone is there is refused.
    const again = await api.signIn({ verifyUser: true });
    // Another account's passkey was used: this page is no longer that account's.
    if (me && again?.id !== me.id) {
      reload();
      return null;
    }
    return change();
  }

  async function act(change: () => Promise<SignInWays>, done: string) {
    setError(null);
    setSaid(null);
    setBusy(true);
    try {
      const changed = await checked(change);
      if (changed) {
        setWays(changed);
        setSaid(done);
        setAsking(null);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const passkeys = ways?.passkeys ?? [];
  const note = wayBack(me, email);
  return (
    <section aria-labelledby="ways" id="ways-section" className="settings-section">
      <h2 id="ways">Ways to sign in</h2>
      <p className="muted">
        You sign in with a passkey. Make a second one on another device, or in a passkey manager, so
        that losing one does not lock you out.
      </p>
      {ways ? (
        <ul className="invitation-rows" aria-label="Your passkeys" ref={list}>
          {passkeys.map((passkey, index) => {
            const name = `Passkey ${index + 1}`;
            return (
              <li key={passkey.id} className="invitation-row" data-passkey={passkey.id}>
                <span className="grow passkey-name">
                  <strong>
                    {name}, made on {day(passkey.createdAt)}
                  </strong>
                  <span className="muted">{about(passkey)}</span>
                </span>
                {passkeys.length < 2 ? null : asking === passkey.id ? (
                  <span className="passkey-ask">
                    <span>
                      Remove it? It will open nothing, and your other devices are signed out.
                    </span>
                    <button
                      type="button"
                      className="small danger"
                      disabled={busy}
                      onClick={() =>
                        void act(
                          () => api.removePasskey(passkey.id),
                          "The passkey is removed, and your other devices are signed out.",
                        )
                      }
                    >
                      Remove {name.toLowerCase()}
                    </button>
                    <button
                      type="button"
                      className="small"
                      data-keep
                      disabled={busy}
                      onClick={() => setAsking(null)}
                    >
                      Keep it
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="quiet-action"
                    disabled={busy}
                    aria-label={`Remove ${name.toLowerCase()}, made on ${day(passkey.createdAt)}`}
                    onClick={() => {
                      setSaid(null);
                      setError(null);
                      setAsking(passkey.id);
                    }}
                  >
                    Remove
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      {ways && passkeys.length === 1 ? (
        <p className="muted">
          This is your only way to sign in, so it cannot be removed. Add another passkey first.
        </p>
      ) : null}
      {ways ? (
        <p className="passkey-add">
          <button
            type="button"
            disabled={busy}
            onClick={() => void act(() => api.addPasskey(), "The new passkey is added.")}
          >
            Add a passkey
          </button>
        </p>
      ) : null}
      {said ? <p role="status">{said}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {ways ? (
        <p className="muted">
          You may be asked for a passkey you already have first.
          {email?.email && email.verified
            ? " A notice goes to your e-mail address whenever a passkey is added or removed."
            : ""}
        </p>
      ) : null}
      {note ? <p className="muted">{note}</p> : null}
    </section>
  );
}
