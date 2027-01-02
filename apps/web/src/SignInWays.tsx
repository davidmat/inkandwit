/**
 * Ways to sign in (milestone 19, criterion 9; docs/accounts.md), in Membership: the account's
 * passkeys, and the Google account that opens it where the admin turned that on (decisions 816
 * to 818). A way can be added, and one removed while another remains. A change needs a check of
 * who is using the session in the last ten minutes, as for the e-mail address: the passkey's (a
 * fingerprint, a face or a PIN) while the account has a passkey, asked for on this page, and
 * Google's only for an account that signs in with nothing else, which leaves the page and comes
 * back.
 */
import type { AccountEmail, GoogleOutcome, Me, Passkey, SignInWays } from "@library/schema";
import { useEffect, useRef, useState } from "react";
import { Status } from "./announce";
import { type Api, ApiError } from "./api";
import { forgetGoogleReturn, GoogleMark, googleReturn } from "./google";
import { Said } from "./Layout";
import { day } from "./when";

/** Where a passkey is kept and when it last signed in, in words. */
function about(passkey: Passkey): string {
  const kept = passkey.synced ? "In a passkey manager" : "On one device";
  return `${kept}, ${passkey.lastUsedAt ? `last used on ${day(passkey.lastUsedAt)}` : "not used yet"}`;
}

/** What losing every way to sign in would mean for this account, in one line. */
function wayBack(
  me: Me | null,
  email: AccountEmail | null,
  ways: SignInWays | null,
): string | null {
  if (!me || !email || !ways) return null;
  if (me.admin)
    return "The admin's account opens the admin portal, so it signs in with a passkey only, and no link by e-mail gets you back into it. Keep a second passkey.";
  const lost =
    ways.passkeys.length === 0
      ? "you can no longer sign in to your Google account"
      : ways.google
        ? "you lose every passkey and your Google account"
        : "you lose every passkey";
  if (email.email && email.verified)
    return `If ${lost}, a link sent to ${email.email} gets you back in: choose "Lost your passkey?" where you sign in.`;
  return `Your account has no confirmed e-mail address, so nothing gets you back in if ${lost}. Confirm one under E-mail address.`;
}

/** The row of the Google account, as `asking` names it: no passkey has this id. */
const GOOGLE = "google";

/** What this page says after a round trip to Google, and whether it is good news. */
const RETURNED: Partial<Record<GoogleOutcome, { said: string; good: boolean }>> = {
  added: {
    said: "Your Google account is added. It signs in to your account from now on.",
    good: true,
  },
  checked: {
    said: "Confirmed with Google. For ten minutes you can change the ways you sign in and your e-mail address.",
    good: true,
  },
  taken: {
    said: "That Google account already opens another account, so it was not added.",
    good: false,
  },
  other: {
    said: "That is not the Google account that opens this account. Nothing was changed.",
    good: false,
  },
  off: { said: "Signing in with Google is not available.", good: false },
  failed: {
    said: "The round trip to Google did not finish, and nothing was changed. Try again.",
    good: false,
  },
};

export function SignInWaysSection({
  api,
  reload = () => window.location.reload(),
  navigate = (url) => window.location.assign(url),
}: {
  api: Api;
  reload?: () => void;
  /** Leaves the app for another address: Google's, for a round trip. */
  navigate?: (url: string) => void;
}) {
  const [me, setMe] = useState<Me | null>(null);
  const [email, setEmail] = useState<AccountEmail | null>(null);
  const [ways, setWays] = useState<SignInWays | null>(null);
  // The way in whose removal is being asked about: a passkey's id, or the Google account.
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // What a round trip to Google came to, read once from the address it came back to.
  const [returned] = useState(() => {
    const back = googleReturn(window.location.search);
    return back ? RETURNED[back.outcome] : undefined;
  });
  const [said, setSaid] = useState<string | null>(returned?.good ? returned.said : null);
  const [error, setError] = useState<string | null>(
    returned && !returned.good ? returned.said : null,
  );
  // A change was refused until Google confirms who is using the session.
  const [confirm, setConfirm] = useState(false);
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
    forgetGoogleReturn();
    api.me().then(setMe, () => {});
    api.accountEmail().then(setEmail, () => {});
    api.signInWays().then(setWays, (e: Error) => setError(e.message));
  }, [api]);

  /**
   * Makes a change; without a check in the last ten minutes, after the passkey. An account that
   * signs in with Google alone confirms with Google instead, which leaves the page: it is asked
   * to, and nothing is changed yet.
   */
  async function checked<T>(change: () => Promise<T>): Promise<T | null> {
    try {
      return await change();
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 403) throw e;
    }
    if (ways?.check === "google") {
      setConfirm(true);
      return null;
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
    setConfirm(false);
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

  /** Leaves for Google, to add a Google account or to confirm with the one the account has. */
  async function toGoogle(purpose: "add" | "check") {
    setError(null);
    setSaid(null);
    setConfirm(false);
    setBusy(true);
    try {
      const url = await checked(() => api.googleStart({ purpose }));
      if (url) return navigate(url);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }

  const passkeys = ways?.passkeys ?? [];
  const google = ways?.google ?? null;
  // A way in can go while another remains.
  const several = passkeys.length + (google ? 1 : 0) > 1;
  const note = wayBack(me, email, ways);
  return (
    <section aria-labelledby="ways" id="ways-section" className="settings-section">
      <h2 id="ways">Ways to sign in</h2>
      <p className="muted">
        {ways && passkeys.length === 0
          ? "You sign in with Google. Add a passkey to sign in without it, and so that losing your Google account does not lock you out."
          : "You sign in with a passkey. Make a second one on another device, or in a passkey manager, so that losing one does not lock you out."}
      </p>
      {ways ? (
        <ul className="invitation-rows" aria-label="Your ways to sign in" ref={list}>
          {passkeys.map((passkey, index) => {
            const name = `Passkey ${index + 1}`;
            return (
              <li key={passkey.id} className="invitation-row" data-passkey={passkey.id}>
                <span className="grow passkey-name">
                  <strong>
                    {name}, made on {day(passkey.createdAt)}
                  </strong>
                  <span className="muted">
                    {about(passkey)}
                    {passkey.current ? ". You signed in with this one" : ""}
                  </span>
                </span>
                {!several ? null : asking === passkey.id ? (
                  <span className="passkey-ask">
                    <span>
                      {passkey.current ? "This is the passkey you are using now. " : ""}
                      Remove it? It will open nothing, and your other devices are signed out and
                      assistants disconnected.
                    </span>
                    <button
                      type="button"
                      className="small danger"
                      disabled={busy}
                      onClick={() =>
                        void act(
                          () => api.removePasskey(passkey.id),
                          "The passkey is removed, and your other devices are signed out and assistants disconnected.",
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
          {google ? (
            <li className="invitation-row" data-passkey={GOOGLE}>
              <span className="grow passkey-name">
                <strong>
                  Google account{google.label ? ` ${google.label}` : ""}, added on{" "}
                  {day(google.createdAt)}
                </strong>
                <span className="muted">
                  Whoever signs in to it opens your library,{" "}
                  {google.lastUsedAt ? `last used on ${day(google.lastUsedAt)}` : "not used yet"}
                </span>
              </span>
              {!several ? null : asking === GOOGLE ? (
                <span className="passkey-ask">
                  <span>
                    Remove it? It will open nothing, and your other devices are signed out and
                    assistants disconnected.
                  </span>
                  <button
                    type="button"
                    className="small danger"
                    disabled={busy}
                    onClick={() =>
                      void act(
                        () => api.removeGoogle(),
                        "The Google account is removed, and your other devices are signed out and assistants disconnected.",
                      )
                    }
                  >
                    Remove the Google account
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
                  aria-label="Remove the Google account"
                  onClick={() => {
                    setSaid(null);
                    setError(null);
                    setAsking(GOOGLE);
                  }}
                >
                  Remove
                </button>
              )}
            </li>
          ) : null}
        </ul>
      ) : null}
      {ways && !several ? (
        <p className="muted">
          This is your only way to sign in, so it cannot be removed.{" "}
          {passkeys.length === 0 ? "Add a passkey first." : "Add another passkey first."}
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
          {ways.googleOffered && !google ? (
            <button
              type="button"
              className="with-google"
              disabled={busy}
              onClick={() => void toGoogle("add")}
            >
              <GoogleMark />
              Add a Google account
            </button>
          ) : null}
        </p>
      ) : null}
      {confirm ? (
        <>
          <Status className="passkey-add">
            Continue with Google first, to show that it is you. You come back to this page and can
            then make your change.
          </Status>
          <p className="passkey-add">
            <button
              type="button"
              className="with-google"
              disabled={busy}
              onClick={() => void toGoogle("check")}
            >
              <GoogleMark />
              Continue with Google
            </button>
          </p>
        </>
      ) : null}
      {said ? <Status>{said}</Status> : null}
      <Said message={error} />
      {ways ? (
        <p className="muted">
          {ways.check === "google"
            ? "You may be asked to continue with Google first."
            : "You may be asked for a passkey you already have first."}
          {email?.email && email.verified
            ? " A notice goes to your e-mail address whenever a way to sign in is added or removed."
            : ""}
        </p>
      ) : null}
      {note ? <p className="muted">{note}</p> : null}
    </section>
  );
}
