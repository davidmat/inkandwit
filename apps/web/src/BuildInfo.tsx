import { useEffect } from "react";
import type { Api } from "./api";

/**
 * Marks the page with the commit the API reports, as `data-api-commit` on the root element, so the
 * deploy check can see that the served web app reaches the new API without any page showing a
 * commit (decisions 600 and 601).
 */
export function ApiCommitMark({ api: client }: { api: Pick<Api, "health"> }) {
  useEffect(() => {
    let cancelled = false;
    const root = document.documentElement;
    client
      .health()
      .then((health) => {
        if (!cancelled) root.dataset.apiCommit = health.commit;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      delete root.dataset.apiCommit;
    };
  }, [client]);
  return null;
}
