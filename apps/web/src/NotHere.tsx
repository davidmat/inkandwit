/**
 * The two pages the router shows when it has no page of the app's to show (decision 906): an
 * address the app has no page for, and a page that broke while it was drawn. Both stand inside
 * the shell, so every way out of them is where it always is.
 */
import { useEffect, useState } from "react";
import { Empty, Loading, PageHeader } from "./Layout";
import { missingFile, reportError } from "./report";
import { usePageTitle } from "./title";

const TO_LIBRARY = (
  <a className="button" href="/">
    Go to your Library
  </a>
);

/** An address with no page behind it: a link that was mistyped, or a page the app no longer has. */
export function NotFound() {
  usePageTitle("Nothing here");
  return (
    <div>
      <PageHeader title="Nothing here" />
      <Empty action={TO_LIBRARY}>
        Nothing is at this address. It may have been mistyped, or the page has moved.
      </Empty>
    </div>
  );
}

/** When this tab last loaded a screen anew because a file of it was gone. */
const ANEW = "library.loaded-anew";
const ANEW_MS = 60_000;

/**
 * Loads the address once more when a file of the screen was gone: the app is of a version whose
 * files are no longer there, and a new start has the one that is (#949). Once a minute at most, so
 * a file that is really missing ends on the page below.
 */
export function loadAnew(error: unknown, reload = () => window.location.reload()): boolean {
  if (!missingFile(error) || navigator.onLine === false) return false;
  try {
    if (Date.now() - Number(sessionStorage.getItem(ANEW) ?? 0) < ANEW_MS) return false;
    sessionStorage.setItem(ANEW, String(Date.now()));
  } catch {
    // Without a memory it could go round and round.
    return false;
  }
  reload();
  return true;
}

/**
 * A page that broke while it was drawn. What broke is for the console, not for a member; the
 * page offers the one thing that helps, which is to load it again.
 */
export function Crashed({ error }: { error: unknown }) {
  usePageTitle("This page could not be shown");
  const [anew, setAnew] = useState(() => missingFile(error));
  useEffect(() => {
    if (loadAnew(error)) return;
    setAnew(false);
    console.error(error);
    reportError(error, true);
  }, [error]);
  if (anew) return <Loading />;
  return (
    <div>
      <PageHeader title="This page could not be shown" />
      <div className="failure">
        <p role="alert">It ran into a problem while it was being drawn.</p>
        <button type="button" onClick={() => window.location.reload()}>
          Reload the page
        </button>
      </div>
    </div>
  );
}

/** The router's part: the two pages above, for every route that names none of its own. */
export const WHEN_NOT_HERE = {
  defaultNotFoundComponent: NotFound,
  defaultErrorComponent: Crashed,
};
