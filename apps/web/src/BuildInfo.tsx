import type { Health } from "@library/schema";
import { useEffect, useState } from "react";
import type { Api } from "./api";
import { UpdateLine } from "./UpdateNotice";

type ApiState = { kind: "loading" } | { kind: "ok"; health: Health } | { kind: "error" };

/**
 * Shows the web app's own commit and the commit the API reports on `GET /health`. Only the admin
 * page shows it (decision 600).
 */
export function BuildInfo({
  api: client,
  webCommit,
}: {
  api: Pick<Api, "health">;
  webCommit: string;
}) {
  const [api, setApi] = useState<ApiState>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    client
      .health()
      .then((health) => {
        if (!cancelled) setApi({ kind: "ok", health });
      })
      .catch(() => {
        if (!cancelled) setApi({ kind: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [client]);

  return (
    <dl>
      <dt>Web app commit</dt>
      <dd data-testid="web-commit">{webCommit}</dd>
      <dt>API commit</dt>
      <dd data-testid="api-commit">
        {api.kind === "loading" && "checking…"}
        {api.kind === "error" && "API unreachable"}
        {api.kind === "ok" && `${api.health.commit} (${api.health.environment})`}
      </dd>
      <UpdateLine />
    </dl>
  );
}

/**
 * Marks the page with the commit the API reports, as `data-api-commit` on the root element, so the
 * deploy check can see that the served web app reaches the new API without the welcome screen
 * showing any commit (decision 600).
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
