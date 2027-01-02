import { createFileRoute, useRouter } from "@tanstack/react-router";
import { api } from "../config";
import { DraftPage } from "../WritingDesk";

export const Route = createFileRoute("/desk/drafts/$draftId")({
  component: function DraftRoute() {
    const { draftId } = Route.useParams();
    const router = useRouter();
    // No `key`: the page itself knows an address it moved to from one the member went to.
    return (
      <DraftPage
        api={api}
        draftId={draftId}
        go={(href) => void router.navigate({ href })}
        onMoved={(id) =>
          void router.navigate({
            to: "/desk/drafts/$draftId",
            params: { draftId: id },
            replace: true,
            resetScroll: false,
            viewTransition: false,
          })
        }
      />
    );
  },
});
