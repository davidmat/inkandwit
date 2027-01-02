import { createFileRoute, useRouter } from "@tanstack/react-router";
import { api } from "../config";
import { EncyclopediaPage } from "../Encyclopedia";
import { PageRevisionView } from "../PageRevisionView";

export const Route = createFileRoute("/encyclopedia/$pageId")({
  /** `?revision=<n>` shows what the page said at that revision (decision 1951). */
  validateSearch: (search: Record<string, unknown>): { revision?: number } => {
    const revision = Number(search.revision);
    return Number.isInteger(revision) && revision > 0 ? { revision } : {};
  },
  component: function PageRoute() {
    const { pageId } = Route.useParams();
    const { revision } = Route.useSearch();
    const router = useRouter();
    return revision ? (
      <PageRevisionView
        key={`${pageId}-${revision}`}
        api={api}
        pageId={pageId}
        revision={revision}
        go={(href) => void router.navigate({ href })}
      />
    ) : (
      <EncyclopediaPage key={pageId} api={api} pageId={pageId} />
    );
  },
});
