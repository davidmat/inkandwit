import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { CollectionPage } from "../Collections";
import { api } from "../config";

export const Route = createFileRoute("/collections/$collectionId")({
  component: function CollectionRoute() {
    const { collectionId } = Route.useParams();
    const navigate = useNavigate();
    return (
      <CollectionPage
        key={collectionId}
        api={api}
        collectionId={collectionId}
        // A Collection that was removed gives up its place in the history.
        navigate={(href) => void navigate({ href, replace: true })}
      />
    );
  },
});
