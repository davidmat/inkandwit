/**
 * "Lost your passkey?" (milestone 19, criterion 10; docs/accounts.md): a member with no passkey
 * left types the account's e-mail address and is sent a link that adds a new passkey. The answer
 * is the same for every address, so this page never says whether an account has it.
 */
import { RECOVERY_MINUTES } from "@library/schema";
import { type FormEvent, useState } from "react";
import type { Api } from "./api";

const LASTS = RECOVERY_MINUTES === 60 ? "an hour" : `${RECOVERY_MINUTES} minutes`;

export function Recover({ api }: { api: Api }) {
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
      await api.recover(email);
      setAskedFor(email);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (askedFor)
    return (
      <section className="sign-in" aria-label="Lost your passkey?">
        <p className="welcome-line" role="status">
          If an account has the confirmed address <strong>{askedFor}</strong>, a link is on its way
          there.
        </p>
        <p className="welcome-line">
          The link works once, for {LASTS}. Open it on the device you want to sign in on and create
          a new passkey there.
        </p>
        <p className="muted">
          <small>
            No message after a few minutes? Look at the address above and in the spam folder. Only
            an address that was confirmed on the account can be used. An account is sent one link in{" "}
            {LASTS}: if you asked a moment ago, the first message is the one to open.
          </small>
        </p>
        <p className="sign-in-help">
          <a href="/">Back to sign in</a>
        </p>
      </section>
    );
  return (
    <section className="sign-in" aria-label="Lost your passkey?">
      <form onSubmit={(event) => void submit(event)}>
        <p className="welcome-line">
          Lost your passkey? Type your account's e-mail address, and a link that lets you create a
          new passkey is sent to it.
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
      <p className="sign-in-help">
        <a href="/">Back to sign in</a>
      </p>
    </section>
  );
}
