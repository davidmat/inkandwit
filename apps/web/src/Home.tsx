import type { Me } from "@library/schema";
import { useEffect, useState } from "react";
import { type Api, ApiError } from "./api";
import { config } from "./config";
import { Loading } from "./Layout";
import { type AllFilter, Library, type LibraryView } from "./Library";

/**
 * Where to go after signing in, from `?continue=`: only the API's sign-in hand-offs, which take the
 * owner back to the consent page of the MCP client that asked to connect (decision 183), to the
 * model test bench (decision 332), to the Chrome extension's connect page (decision 507) or to the
 * admin portal (decision 762). Anything else is ignored. Each has the lines the owner reads on the
 * way.
 */
const HAND_OFFS: Record<string, { signIn: string; signedIn: string }> = {
  "/assistant-sign-in": {
    signIn: "Sign in to connect an assistant to your library.",
    signedIn: "Signed in. Taking you back to connect your assistant…",
  },
  "/bench-sign-in": {
    signIn: "Sign in to open the model test bench.",
    signedIn: "Signed in. Taking you to the model test bench…",
  },
  "/extension-sign-in": {
    signIn: "Sign in to connect the extension to your library.",
    signedIn: "Signed in. Taking you back to connect the extension…",
  },
  "/admin-sign-in": {
    signIn: "Sign in to open the admin portal.",
    signedIn: "Signed in. Taking you to the admin portal…",
  },
};

const handOff = (next: string) => HAND_OFFS[new URL(next).pathname];

export function continueTo(search: string, apiUrl = config.apiUrl): string | null {
  const target = new URLSearchParams(search).get("continue");
  if (!target) return null;
  try {
    const url = new URL(target);
    return url.origin === new URL(apiUrl).origin && Object.hasOwn(HAND_OFFS, url.pathname)
      ? url.href
      : null;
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
  if (me && next) return <p>{handOff(next)?.signedIn}</p>;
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
  // The API's words for a member who deleted their own account and can still keep it.
  const [deleted, setDeleted] = useState<string | null>(null);
  const closedOn = closedDay(window.location.search);

  async function signIn(keepAccount: boolean) {
    setError(null);
    setBusy(true);
    try {
      const me = await api.signIn(keepAccount ? { keepAccount } : undefined);
      onSignedIn(me);
      window.dispatchEvent(new Event("library:signed-in"));
    } catch (e) {
      // 409: the passkey was accepted, and the account is one its member deleted.
      if (e instanceof ApiError && e.status === 409 && !keepAccount) setDeleted(e.message);
      else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (deleted)
    return (
      <section className="sign-in" aria-label="Keep your account">
        <p className="welcome-line" role="status">
          {deleted}
        </p>
        <button
          type="button"
          className="primary large"
          disabled={busy}
          onClick={() => void signIn(true)}
        >
          Keep my account
        </button>
        <p className="muted">
          <small>Your passkey is asked for once more. To leave it deleted, close this page.</small>
        </p>
        {error && <p role="alert">{error}</p>}
      </section>
    );
  return (
    <section className="sign-in" aria-label="Sign in">
      <p className="welcome-line">
        {closedOn
          ? `Your account is closed and will be deleted for good on ${closedOn}. To keep it, sign in before then.`
          : (next && handOff(next)?.signIn) ||
            "Everything you want to come back to. Sign in with the passkey you created from your invite."}
      </p>
      <button
        type="button"
        className="primary large"
        disabled={busy}
        onClick={() => void signIn(false)}
      >
        Sign in with a passkey
      </button>
      {error && <p role="alert">{error}</p>}
      <p className="sign-in-help">
        <a href="/recover">Lost your passkey?</a>
      </p>
    </section>
  );
}

const DAY = new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeZone: "UTC" });

/** The day in `?closed=`, where the app lands after a member deleted their account, in words. */
export function closedDay(search: string): string | null {
  const day = new URLSearchParams(search).get("closed");
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(at) ? null : DAY.format(at);
}
