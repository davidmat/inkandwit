import { createFileRoute, redirect } from "@tanstack/react-router";
import { api } from "../config";
import { Home } from "../Home";
import { filterFrom, viewFrom } from "../Library";

/** What the Library's address may carry: the view, the All view's filters, and where to go next. */
const KEPT = ["shelf", "in", "type", "collection", "continue"] as const;
type LibrarySearch = Partial<Record<(typeof KEPT)[number], string>>;

/** The Library; `?shelf=` picks the view (Reading by default), `in`, `type` and `collection` filter All. */
export const Route = createFileRoute("/")({
  // The Library is in the app's own file already: a chunk of its own held this function alone, and
  // cost every start a trip (#857).
  codeSplitGroupings: [],
  // Every parameter the Library reads is kept, so a navigation inside the app (Back from an item)
  // does not strip the All view's filters (#273).
  validateSearch: (search: Record<string, unknown>): LibrarySearch => {
    const kept: LibrarySearch = {};
    for (const key of KEPT) {
      const value = search[key];
      if (typeof value === "string") kept[key] = value;
    }
    return kept;
  },
  // Reference is a section of its own now (decision 850): its old address leads there.
  beforeLoad: ({ search }) => {
    if (search.shelf === "reference") throw redirect({ href: "/reference", replace: true });
  },
  component: function Index() {
    const search = Route.useSearch();
    const params = `?${new URLSearchParams(search as Record<string, string>)}`;
    return <Home api={api} view={viewFrom(params)} filter={filterFrom(params)} />;
  },
});
