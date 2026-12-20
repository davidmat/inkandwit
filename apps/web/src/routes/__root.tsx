import { createRootRoute, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { api, config } from "../config";
import { Shell } from "../Shell";

function Root() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const search = useRouterState({ select: (s) => s.location.searchStr });
  const navigate = useNavigate();
  return (
    <Shell
      api={api}
      path={path}
      search={search}
      navigate={(to) => void navigate({ to })}
      adminUrl={config.adminUrl}
    >
      <Outlet />
    </Shell>
  );
}

export const Route = createRootRoute({ component: Root });
