/**
 * The Library, a Collection or the Encyclopedia on the real API client, for the drop test in
 * Chromium. The page's address picks it: `#collection=<id>` shows that Collection,
 * `#encyclopedia` the Encyclopedia's home, anything else the Library.
 */
import { createRoot } from "react-dom/client";
import { createApi } from "../src/api";
import { CollectionPage } from "../src/Collections";
import { EncyclopediaHome } from "../src/Encyclopedia";
import { Library } from "../src/Library";
import { Notices } from "../src/Notices";

const api = createApi("https://api.library.test");
const collection = new URLSearchParams(location.hash.slice(1)).get("collection");
createRoot(document.getElementById("root") as HTMLElement).render(
  <>
    {collection ? (
      <CollectionPage api={api} collectionId={collection} />
    ) : location.hash === "#encyclopedia" ? (
      <EncyclopediaHome api={api} />
    ) : (
      <Library api={api} view="reading" />
    )}
    {/* The shell's place for notices: what a drop saved is said there (decision 827). */}
    <Notices />
  </>,
);
