/**
 * The two pages the router shows when it has no page of the app's to show (decision 906): an
 * address the app has no page for, and a page that broke while it was drawn. Both stand inside
 * the shell, so every way out of them is where it always is.
 */
import { useEffect } from "react";
import { Empty, PageHeader } from "./Layout";
import { reportError } from "./report";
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

/**
 * A page that broke while it was drawn. What broke is for the console, not for a member; the
 * page offers the one thing that helps, which is to load it again.
 */
export function Crashed({ error }: { error: unknown }) {
  usePageTitle("This page could not be shown");
  useEffect(() => {
    console.error(error);
    reportError(error, true);
  }, [error]);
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
