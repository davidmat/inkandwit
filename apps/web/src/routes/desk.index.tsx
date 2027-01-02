import { createFileRoute, useRouter } from "@tanstack/react-router";
import { api } from "../config";
import { WritingDeskPage } from "../WritingDesk";

export const Route = createFileRoute("/desk/")({
  component: function DeskRoute() {
    const router = useRouter();
    return <WritingDeskPage api={api} go={(href) => void router.navigate({ href })} />;
  },
});
