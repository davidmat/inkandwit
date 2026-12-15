import type { Me } from "@library/schema";
import { useEffect, useState } from "react";
import type { Api } from "./api";
import { config } from "./config";
import { Loading } from "./Layout";
import { type AllFilter, Library, type LibraryView } from "./Library";

/**
 * Where to go after signing in, from `?continue=`: only the API's sign-in hand-offs, which take the
 * owner back to the consent page of the MCP client that asked to connect (decision 183), to the
 * model test bench (decision 332) or to the Chrome extension's connect page (decision 507).
 * Anything else is ignored.
 */
const HAND_OFFS = new Set(["/assistant-sign-in", "/bench-sign-in", "/extension-sign-in"]);

/** What is being connected, for the lines the owner reads on the way. */
function connecting(next: string): string {
  return new URL(next).pathname === "/extension-sign-in" ? "the extension" : "your assistant";
}

export function continueTo(search: string, apiUrl = config.apiUrl): string | null {
  const target = new URLSearchParams(search).get("continue");
  if (!target) return null;
  try {
    const url = new URL(target);
    return url.origin === new URL(apiUrl).origin && HAND_OFFS.has(url.pathname) ? url.href : null;
  } catch {
    return null;
  }
}

/** Shows the library when signed in, and a passkey sign-in button otherwise. */
export function Home({
  api,
  navigate = (url) => window.location.assign(url),
  view,
  filter,
}: {
  api: Api;
  navigate?: (url: string) => void;
  /** The Library view to show; read from the address when not given. */
  view?: LibraryView;
  /** The All view's filters; read from the address when not given. */
  filter?: AllFilter;
}) {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const next = continueTo(window.location.search);

  useEffect(() => {
    api.me().then(setMe, (e: Error) => {
      setMe(null);
      setError(e.message);
    });
  }, [api]);

  // Signed in with somewhere to continue to: back to the app that asked to connect.
  useEffect(() => {
    if (me && next) navigate(next);
  }, [me, next, navigate]);

  if (me === undefined) return <Loading rows={6} />;
  if (me && next) return <p>Signed in. Taking you back to connect {connecting(next)}…</p>;
  if (me)
    return (
      <Library
        api={api}
        me={me}
        onSignOut={() => setMe(null)}
        {...(view ? { view } : {})}
        {...(filter ? { initialFilter: filter } : {})}
      />
    );
  return <SignIn api={api} next={next} onSignedIn={setMe} initialError={error} />;
}

/** The welcome screen's form: one passkey button (decision 297). */
export function SignIn({
  api,
  next = continueTo(window.location.search),
  onSignedIn = () => {},
  initialError = null,
}: {
  api: Api;
  next?: string | null;
  onSignedIn?: (me: Me) => void;
  initialError?: string | null;
}) {
  const [error, setError] = useState<string | null>(initialError);
  const [busy, setBusy] = useState(false);
  return (
    <section className="sign-in" aria-label="Sign in">
      <p className="welcome-line">
        {next
          ? new URL(next).pathname === "/extension-sign-in"
            ? "Sign in to connect the extension to your library."
            : "Sign in to connect an assistant to your library."
          : "Everything you want to come back to. Sign in with the passkey you created from your invite."}
      </p>
      <button
        type="button"
        className="primary large"
        disabled={busy}
        onClick={async () => {
          setError(null);
          setBusy(true);
          try {
            const me = await api.signIn();
            onSignedIn(me);
            window.dispatchEvent(new Event("library:signed-in"));
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        Sign in with a passkey
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
