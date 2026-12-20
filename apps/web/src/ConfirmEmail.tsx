/**
 * Where the link in a confirmation mail leads (milestone 19, criterion 6): `/confirm-email` with
 * the token in the fragment, which no server sees until the button here sends it. Nothing is
 * confirmed by opening the page: a mail program that follows links for a preview confirms
 * nothing. It works signed in or signed out, since the link is often opened on another device.
 */
import { useState } from "react";
import type { Api } from "./api";
import { TitleInShell } from "./Confirm";

export const tokenFrom = (hash: string) => new URLSearchParams(hash.replace(/^#/, "")).get("token");

export function ConfirmEmail({ api, hash }: { api: Api; hash: string }) {
  const token = tokenFrom(hash);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!token)
    return (
      <section className="sign-in" aria-label="Confirm your e-mail address">
        <TitleInShell title="Confirm your e-mail address" />
        <p className="welcome-line">There is nothing to confirm here.</p>
        <p>
          <a href="/">Back to the Library</a>
        </p>
      </section>
    );
  if (confirmed)
    return (
      <section className="sign-in" aria-label="Confirm your e-mail address">
        <TitleInShell title="Confirm your e-mail address" />
        <p className="welcome-line" role="status">
          Your account's e-mail address is now <strong>{confirmed}</strong>.
        </p>
        <p>
          <a href="/">Go to the Library</a>
        </p>
      </section>
    );
  return (
    <section className="sign-in" aria-label="Confirm your e-mail address">
      <TitleInShell title="Confirm your e-mail address" />
      <p className="welcome-line">
        Confirm that this e-mail address is yours, for your Ink &amp; Wit account.
      </p>
      <button
        type="button"
        className="primary large"
        disabled={busy}
        onClick={async () => {
          setError(null);
          setBusy(true);
          try {
            setConfirmed((await api.confirmEmail(token)).email);
          } catch (e) {
            setError((e as Error).message);
            setBusy(false);
          }
        }}
      >
        Confirm this address
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
