/**
 * An account without an invitation (decision 1254; docs/accounts.md): a person types an e-mail
 * address and is sent a link that makes one. The answer is the same for every address, so this
 * page never says whether an account has it. While sign-up is closed or full, the API says so.
 */
import { SIGN_UP_MINUTES } from "@library/schema";
import { type FormEvent, useState } from "react";
import type { Api } from "./api";
import { TermsLine } from "./Terms";

const LASTS = SIGN_UP_MINUTES === 60 ? "an hour" : `${SIGN_UP_MINUTES} minutes`;

export function SignUp({ api }: { api: Api }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [askedFor, setAskedFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
          for {LASTS}. If you came from the iPhone app, go back to it afterwards and sign in.
        </p>
        <p className="muted">
          <small>
            No message after a few minutes? Look at the address above and in the spam folder. An
            address is sent one message in {LASTS}: if you asked a moment ago, the first one is the
            one to open.
          </small>
        </p>
        <p className="sign-in-help">
          <a href="/">Back to sign in</a>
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
        <a href="/">I have an account</a>
      </p>
    </section>
  );
}
