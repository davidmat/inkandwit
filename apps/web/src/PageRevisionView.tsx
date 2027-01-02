/**
 * What a page of the Encyclopedia said at one of its revisions (#1024): the text as it was, with
 * the sentences that revision added marked in it, those it took away under it, and the way back to
 * it. What it said of something deleted since is not in it, which the page says.
 */
import { pageWords } from "@library/reader/page";
import type { PageVersion } from "@library/schema";
import { useCallback, useEffect, useState } from "react";
import { useAction } from "./action";
import type { Api } from "./api";
import { useBarsAway } from "./bars";
import { CAUSES, pageHref, pageParts } from "./Encyclopedia";
import { marked } from "./events";
import { Icon } from "./Icon";
import { Empty, Failure, Loading, PageHeader } from "./Layout";
import { notify } from "./notify";
import { usePageTitle } from "./title";
import { Time } from "./when";

export function PageRevisionView({
  api,
  pageId,
  revision,
  go,
}: {
  api: Api;
  pageId: string;
  revision: number;
  /** Goes to a page inside the app. */
  go: (href: string) => void;
}) {
  const [version, setVersion] = useState<PageVersion | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { run } = useAction({ say: "notice", name: "page-failed" });
  usePageTitle(version ? `${version.title}, revision ${revision}` : null);
  useBarsAway();
  const load = useCallback(() => {
    setError(null);
    api.pageVersion(pageId, revision).then(setVersion, (e: Error) => setError(e.message));
  }, [api, pageId, revision]);
  useEffect(load, [load]);

  const putBack = () =>
    run(async () => {
      setBusy(true);
      try {
        const page = await api.restorePageVersion(pageId, revision);
        const made = page.revisions[0]?.activityId;
        notify({
          name: "page-put-back",
          text: `“${page.title}” says again what it said at revision ${revision}.`,
          ...(made
            ? {
                action: {
                  label: "Undo",
                  run: async () => {
                    await api.undo(made);
                    marked(pageId);
                  },
                },
              }
            : {}),
        });
        go(pageHref(pageId));
      } finally {
        setBusy(false);
      }
    });

  // The first revision is the page itself: all of it is new, so nothing of it is marked.
  const first = revision === 1;
  const parts = version?.body
    ? pageParts({
        body: version.body,
        citations: version.citations,
        mediaUrl: api.captureMediaUrl,
        added: first ? [] : version.added,
      })
    : null;
  return (
    <article className="reader-page encyclopedia-page page-revision">
      <nav className="reader-bar" aria-label="Page">
        <a className="icon-button" href={pageHref(pageId)} aria-label="Back to the page">
          <Icon name="back" size={18} />
        </a>
        <span className="grow" />
        {version && !version.current ? (
          <button
            type="button"
            className="small"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void putBack()}
          >
            Put this revision back
          </button>
        ) : null}
      </nav>
      {version ? (
        <div className="reader-main">
          <PageHeader title={version.title} lede={version.summary || undefined} />
          <p className="meta">
            <small>
              Revision {revision} · {CAUSES[version.cause] ?? version.cause} ·{" "}
              <Time at={version.createdAt} />
              {version.reason ? <> · {version.reason}</> : null}
            </small>
          </p>
          <p className="notice" role="note">
            {version.current
              ? "This is what the page says now."
              : "This is what the page said then, not what it says now."}
            {version.withheld ? " What rested on something you deleted since is left out." : null}
            {!first && version.added.length ? " What this revision added is underlined." : null}
          </p>
          <div className="generated">
            {parts ? parts.text : <Empty>Nothing of this revision is left to show.</Empty>}
          </div>
          {version.removed.length ? (
            <section aria-label="Taken away" className="taken-away">
              <h2>What this revision took away</h2>
              <ul>
                {version.removed.map((sentence) => (
                  <li key={sentence}>
                    <del>{pageWords(sentence)}</del>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {parts?.sources}
        </div>
      ) : error ? (
        <Failure message={error} onRetry={load} />
      ) : (
        <Loading rows={8} label="Loading the revision…" />
      )}
    </article>
  );
}
