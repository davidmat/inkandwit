/**
 * An account without an invitation (decision 1254; docs/accounts.md): a person types an e-mail
 * address and is sent a link that makes one. The answer is the same for every address, so this
 * page never says whether an account has it. While sign-up is closed the page says so before anything
 * is typed (#785), since the landing page's button leads here either way; while it is full, the API does.
 * The link opens in the browser, so whoever came from the iPhone app or another hand-off comes
 * back to this page and goes on from it (decision 1365).
 */
import { sitePath, spoken } from "@library/i18n";
import { SIGN_UP_MINUTES } from "@library/schema";
import { type FormEvent, useEffect, useState } from "react";
import type { Api } from "./api";
import { config } from "./config";
import { continueTo, onTheWayTo } from "./Home";
import { TermsLine } from "./Terms";

/** The request slip on this environment's landing page, so a try on staging asks staging. */
export const ASK_FOR_INVITATION = `${config.siteUrl}${sitePath(spoken())}/#invitation`;

const LASTS = SIGN_UP_MINUTES === 60 ? "an hour" : `${SIGN_UP_MINUTES} minutes`;

export function SignUp({
  api,
  next = continueTo(window.location.search),
}: {
  api: Api;
  /** Where to go once there is an account: back to the app that asked. */
  next?: string | null;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [askedFor, setAskedFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);

  // An offer that could not be read closes nothing: the form stays, and its answer says the rest.
  useEffect(() => {
    let here = true;
    api.signInOffer().then(
      (offer) => here && setClosed(!offer.signUp),
      () => undefined,
    );
    return () => {
      here = false;
    };
  }, [api]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const email = typed.trim();
    setError(null);
    setBusy(true);
    try {
      await api.signUp(email);
      setAskedFor(email);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (askedFor)
    return (
      <section className="sign-in" aria-label="Create an account">
        <p className="welcome-line" role="status">
          A message is on its way to <strong>{askedFor}</strong>.
        </p>
        <p className="welcome-line">
          Open the link in it on this device, and create your passkey there. The link works once,
          for {LASTS}.{next ? " Then come back to this page." : ""}
        </p>
        {next ? (
          <a className="button primary large" href={next}>
            I have made my account
          </a>
        ) : null}
        <p className="muted">
          <small>
            No message after a few minutes? Look at the address above and in the spam folder. An
            address is sent one message in {LASTS}: if you asked a moment ago, the first one is the
            one to open.
          </small>
        </p>
        <p className="sign-in-help">
          <a href={onTheWayTo("/", next)}>Back to sign in</a>
        </p>
      </section>
    );
  if (closed)
    return (
      <section className="sign-in" aria-label="Create an account">
        <p className="welcome-line" role="status">
          No new accounts can be made just now.
        </p>
        <p className="welcome-line">
          You can ask for an invitation instead. One person reads every request.
        </p>
        <a className="button primary large" href={ASK_FOR_INVITATION}>
          Ask for an invitation
        </a>
        <p className="sign-in-help">
          <a href={onTheWayTo("/", next)}>I have an account</a>
        </p>
      </section>
    );
  return (
    <section className="sign-in" aria-label="Create an account">
      <form onSubmit={(event) => void submit(event)}>
        <p className="welcome-line">
          A library of your own, for everything you want to come back to. Type your e-mail address,
          and a link that makes your account is sent to it.
        </p>
        <label>
          Your e-mail address
          <input
            type="email"
            required
            value={typed}
            maxLength={254}
            autoComplete="email"
            onChange={(event) => setTyped(event.target.value)}
          />
        </label>
        <button type="submit" className="large" disabled={busy}>
          Send me a link
        </button>
        {error && <p role="alert">{error}</p>}
      </form>
      <TermsLine joining />
      <p className="sign-in-help">
        <a href={onTheWayTo("/", next)}>I have an account</a>
      </p>
    </section>
  );
}
