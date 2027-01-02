import { createFileRoute, useLocation, useRouter } from "@tanstack/react-router";
import { api } from "../config";
import { ItemPage } from "../ItemPage";
import { passageIn } from "../linked-passage";

export const Route = createFileRoute("/items/$itemId")({
  /**
   * `?t=<seconds>` opens a video or audio item's player at that time (decision 281), and
   * `#highlight-<id>` with it says which moment it is: one of a video in the text plays there.
   * Alone, `#highlight-<id>` and `#note-<id>` open the text at that passage (#887), and
   * `#words-<the words>` at words nobody marked (#1025).
   */
  validateSearch: (search: Record<string, unknown>): { t?: number } => {
    const t = Number(search.t);
    return Number.isFinite(t) && t >= 0 ? { t } : {};
  },
  /** Pointing at a link to the item asks for its data, which the reader then takes (decision 411). */
  loader: ({ params, preload }) => {
    if (preload) api.prefetchItem?.(params.itemId);
  },
  component: function ItemRoute() {
    const { itemId } = Route.useParams();
    const { t } = Route.useSearch();
    const hash = useLocation({ select: (location) => location.hash });
    const router = useRouter();
    return (
      <ItemPage
        key={itemId}
        api={api}
        itemId={itemId}
        startAt={t ?? null}
        passage={passageIn(hash)}
        navigate={(href) => void router.navigate({ href })}
      />
    );
  },
});
