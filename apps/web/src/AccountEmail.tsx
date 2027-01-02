/**
 * The account's e-mail address (milestone 19, criterion 6; docs/accounts.md), in Membership. The
 * address changes only when the link sent to the new one is opened; until then the account keeps
 * the one it has. Asking needs a passkey that checked who is using it (a fingerprint, a face or a
 * PIN) in the last ten minutes, so without one the passkey is asked for first. An account that
 * signs in with Google alone confirms with Google instead (decision 817), which leaves the page.
 */
import { type AccountEmail, EMAIL_CONFIRM_HOURS, type Me } from "@library/schema";
import { type FormEvent, useEffect, useState } from "react";
import { Status } from "./announce";
import { type Api, ApiError } from "./api";
import { GoogleMark } from "./google";
import { Said } from "./Layout";

/** Where the address typed waits while the page is away at Google, in this tab alone (#948). */
const TYPED = "library.email-typed";

const waiting = {
  read: () => {
    try {
      return sessionStorage.getItem(TYPED) ?? "";
    } catch {
      return "";
    }
  },
  keep: (email: string) => {
    try {
      if (email) sessionStorage.setItem(TYPED, email);
      else sessionStorage.removeItem(TYPED);
    } catch {
      // A browser that keeps nothing: the address is typed again.
    }
  },
};

export function EmailSection({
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
  const [account, setAccount] = useState<AccountEmail | null>(null);
  const [typed, setTyped] = useState(waiting.read);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The link was refused until Google confirms who is using the session.
  const [confirm, setConfirm] = useState(false);
  // The one check this account is asked for, so the page names only that (#500).
  const [check, setCheck] = useState<"passkey" | "google" | null>(null);
  useEffect(() => {
    waiting.keep("");
    api.me().then(setMe, () => {});
    api.accountEmail().then(setAccount, (e: Error) => setError(e.message));
    api.signInWays().then(
      (ways) => setCheck(ways.check === "google" ? "google" : "passkey"),
      () => {},
    );
  }, [api]);

  /** Asks for the link; without a passkey check in the last ten minutes, after the passkey. */
  async function ask(email: string): Promise<AccountEmail | null> {
    try {
      return await api.changeEmail(email);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 403) throw e;
    }
    // An account that signs in with Google alone confirms with Google, which leaves the page.
    if ((await api.signInWays()).check === "google") {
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
    return api.changeEmail(email);
  }

  async function toGoogle() {
    setError(null);
    setBusy(true);
    try {
      const url = await api.googleStart({ purpose: "check" });
      waiting.keep(typed.trim());
      return navigate(url);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }

  async function submit(event: FormEvent, email: string) {
    event.preventDefault();
    setError(null);
    setConfirm(false);
    setBusy(true);
    try {
      const asked = await ask(email.trim());
      if (asked) {
        setAccount(asked);
        setTyped("");
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const unconfirmed = account?.email && !account.verified ? account.email : null;
  return (
    <section aria-labelledby="email" id="email-section" className="settings-section">
      <h2 id="email">E-mail address</h2>
      <p className="muted">
        Ink &amp; Wit writes to this address only about your account: to confirm the address, when
        it changes, and when the account is closed.
      </p>
      {account ? (
        <p className="account-email">
          {account.email ? (
            <>
              <strong>{account.email}</strong>{" "}
              <span className="chip">{account.verified ? "Confirmed" : "Not confirmed yet"}</span>
            </>
          ) : (
            "Your account has no e-mail address yet."
          )}
        </p>
      ) : null}
      {account?.pending ? (
        <Status>
          A confirmation link is on its way to <strong>{account.pending}</strong>. Open it within{" "}
          {EMAIL_CONFIRM_HOURS} hours.{" "}
          {account.email && account.verified
            ? "Until then your address stays as it is."
            : "Until then the address is not confirmed."}
        </Status>
      ) : null}
      {unconfirmed && account?.pending !== unconfirmed ? (
        <form className="inline-form" onSubmit={(event) => void submit(event, unconfirmed)}>
          <button type="submit" className="small" disabled={busy}>
            Send a confirmation link to this address
          </button>
        </form>
      ) : null}
      {account ? (
        <form
          className="inline-form settings-add labelled"
          onSubmit={(event) => void submit(event, typed)}
        >
          <label>
            {account.email ? "A new address" : "Your e-mail address"}
            <input
              type="email"
              value={typed}
              maxLength={254}
              autoComplete="email"
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          <button type="submit" disabled={busy || !typed.trim()}>
            Send confirmation link
          </button>
        </form>
      ) : null}
      {confirm ? (
        <>
          <Status className="passkey-add">
            Continue with Google first, to show that it is you. You come back to Membership and can
            then send the link.
          </Status>
          <p className="passkey-add">
            <button
              type="button"
              className="with-google"
              disabled={busy}
              onClick={() => void toGoogle()}
            >
              <GoogleMark />
              Continue with Google
            </button>
          </p>
        </>
      ) : null}
      {account ? (
        <p className="muted">
          {check === "google"
            ? "You may be asked to continue with Google first. "
            : check === "passkey"
              ? "You may be asked for your passkey first. "
              : ""}
          The link goes to the new address, and your account's address changes when you open it.
        </p>
      ) : null}
      <Said message={error} />
    </section>
  );
}
