import { createFileRoute, redirect } from "@tanstack/react-router";

/** The Archive page is gone (decision 205): its address opens the Library's Archive view. */
export const Route = createFileRoute("/stacks")({
  beforeLoad: () => {
    throw redirect({ href: "/?shelf=stacks", replace: true });
  },
});
