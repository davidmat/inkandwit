import { createFileRoute } from "@tanstack/react-router";
import { api } from "../config";
import { EncyclopediaHome } from "../Encyclopedia";

type HomeSearch = { kind?: string; find?: string };

/**
 * The Encyclopedia's home; `?kind=` lists the pages of one kind, and `?find=` is what is typed in
 * its field (decision 902): the pages whose name holds it.
 */
export const Route = createFileRoute("/encyclopedia/")({
  validateSearch: (search: Record<string, unknown>): HomeSearch => {
    // An address written by hand: the router reads `?find=2026` as a number, and a name may be
    // one. The app's own links write such a word in quotes (`homeHref`).
    const find =
      typeof search.find === "string" || typeof search.find === "number" ? `${search.find}` : "";
    return {
      ...(typeof search.kind === "string" ? { kind: search.kind } : {}),
      ...(find ? { find } : {}),
    };
  },
  component: function EncyclopediaRoute() {
    const { kind, find } = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
      <EncyclopediaHome
        api={api}
        kind={kind}
        find={find ?? ""}
        // In place of the entry the home is in, so the way back does not step through letters.
        onFind={(words) =>
          void navigate({
            search: (now: HomeSearch): HomeSearch => ({
              ...(now.kind ? { kind: now.kind } : {}),
              ...(words ? { find: words } : {}),
            }),
            replace: true,
          })
        }
      />
    );
  },
});
