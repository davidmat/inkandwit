/**
 * Where an invite link leads: `/register` with the token in the fragment, which never reaches a
 * server until this page sends it. The link makes a new account, for which a name is typed, or
 * (decision 578, and a recovery link of milestone 19, criterion 10) adds a passkey to the account
 * it names, which asks for nothing but the passkey. The page asks the API which, so that nobody
 * types a name that is thrown away. Where the admin turned it on, a new account can be made with
 * a Google account instead of a passkey (decision 816): the name is typed here all the same, and
 * the page then leaves for Google.
 */

import { ACCOUNT_NAME_MAX, type InviteLink } from "@library/schema";
import { type FormEvent, useEffect, useState } from "react";
import { Status } from "./announce";
import { type Api, ApiError } from "./api";
import { SIGNED_IN } from "./events";
import { NO_PASSKEYS, NO_PASSKEYS_BUT_GOOGLE } from "./failures";
import { GoogleMark } from "./google";
import { Failure, Loading, Said } from "./Layout";
import { TermsLine } from "./Terms";

/** Reads the invite token from the link's fragment (#invite=…), which never reaches a server. */
export function inviteToken(hash: string): string | null {
  return new URLSearchParams(hash.replace(/^#/, "")).get("invite");
}

export function Register({
  api,
  hash,
  onDone,
  navigate = (url) => window.location.assign(url),
}: {
  api: Api;
  hash: string;
  onDone: () => void;
  /** Leaves the app for another address: Google's, for a round trip. */
  navigate?: (url: string) => void;
}) {
  const token = inviteToken(hash);
  const [google, setGoogle] = useState(false);
  // What the link is for; "over" for one that was used, withdrawn or is too old.
  const [link, setLink] = useState<InviteLink | "over" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks again after a failure.
  useEffect(() => {
    if (!token) return;
    let current = true;
    setError(null);
    api.inviteLink(token).then(
      (answer) => current && setLink(answer),
      (e: Error) => {
        if (!current) return;
        if (e instanceof ApiError && e.status === 403) setLink("over");
        else setError(e.message);
      },
    );
    return () => {
      current = false;
    };
  }, [api, token, attempt]);

  useEffect(() => {
    // Without an answer the page offers the passkey alone.
    api.signInOffer().then(
      (offer) => setGoogle(offer.google),
      () => {},
    );
  }, [api]);

  if (!token)
    return (
      <>
        <p role="alert">This page needs the link from an invitation, opened as it was sent.</p>
        <p className="sign-in-help">
          <a href="/">Back to sign in</a>
        </p>
      </>
    );
  if (link === "over")
    return (
      <>
        <p role="alert">
          This link no longer works. An invitation works once. A link you asked for, to sign up or
          back into an account, works once too, for an hour.
        </p>
        <p>
          <a href="/recover">Ask for a new link into your account</a>,{" "}
          <a href="/sign-up">ask for a new link to sign up</a>, or, if somebody invited you, ask
          them for a new invitation.
        </p>
      </>
    );
  if (!link)
    return error ? (
      <Failure message={error} onRetry={() => setAttempt((n) => n + 1)} />
    ) : (
      <Loading rows={3} />
    );

  const account = link.account;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      await (account === null ? api.register(token, name.trim()) : api.register(token));
      // The shell loads the account again on this event, as after a sign-in.
      window.dispatchEvent(new Event(SIGNED_IN));
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  /** Makes the account with Google: the page it comes back to is the library, or says why not. */
  async function withGoogle(form: HTMLFormElement | null) {
    // The name is asked for here as for a passkey: the browser says so when it is missing.
    if (!token || !form?.reportValidity()) return;
    setBusy(true);
    setError(null);
    try {
      navigate(await api.googleStart({ purpose: "register", token, name: name.trim() }));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const offered = account === null && google;
  const passkeys = api.passkeysWork?.() !== false;
  return (
    <form onSubmit={submit}>
      {account === null ? (
        <>
          <p className="welcome-line">
            {link.signUp ? "Your address is confirmed. " : "You have been invited. "}
            {offered
              ? "Type your name, then make your account with a passkey or with Google."
              : "Create a passkey to make your account."}
          </p>
          <label>
            Your name
            <input
              required
              maxLength={ACCOUNT_NAME_MAX}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
            />
          </label>
        </>
      ) : (
        <p className="welcome-line">
          This link adds a new passkey to the account of <strong>{account}</strong>. Create it on
          the device you want to sign in on.
        </p>
      )}
      {passkeys ? (
        <button type="submit" className="large" disabled={busy}>
          Create passkey
        </button>
      ) : (
        <Status>{offered ? NO_PASSKEYS_BUT_GOOGLE : NO_PASSKEYS}</Status>
      )}
      {offered ? (
        <button
          type="button"
          className="large with-google"
          disabled={busy}
          onClick={(event) => void withGoogle(event.currentTarget.form)}
        >
          <GoogleMark />
          Continue with Google
        </button>
      ) : null}
      {offered ? (
        <p className="muted">
          <small>
            A passkey stays on your devices or in your passkey manager. With Google, whoever signs
            in to that Google account opens your library; Ink &amp; Wit is told which account it is
            and its address, and nothing else. You can add the other way later, in Membership.
          </small>
        </p>
      ) : null}
      {account === null ? <TermsLine joining /> : null}
      {account === null ? null : (
        <p className="muted">
          <small>
            The library and its settings stay as they are. Passkeys the account already has keep
            working until they are removed in Membership, under Ways to sign in.
          </small>
        </p>
      )}
      <Said message={error} />
    </form>
  );
}
