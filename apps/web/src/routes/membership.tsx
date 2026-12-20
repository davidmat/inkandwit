import { createFileRoute, useRouterState } from "@tanstack/react-router";
import { api } from "../config";
import { MembershipPage } from "../Membership";

export const Route = createFileRoute("/membership")({
  component: MembershipRoute,
});

function MembershipRoute() {
  // The address names the part that is shown (decision 826).
  const search = useRouterState({ select: (s) => s.location.searchStr });
  return <MembershipPage api={api} search={search} />;
}
