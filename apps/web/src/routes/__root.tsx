import { createRootRoute, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { Announcer } from "../announce";
import { api, config } from "../config";
import { Shell } from "../Shell";

function Root() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const search = useRouterState({ select: (s) => s.location.searchStr });
  const navigate = useNavigate();
  return (
    <>
      <Shell
        api={api}
        path={path}
        search={search}
        navigate={(to, options) => void navigate({ to, ...options })}
        adminUrl={config.adminUrl}
      >
        <Outlet />
      </Shell>
      {/* Beside the shell, so it is there signed out too, and behind no dialog (#863). */}
      <Announcer />
    </>
  );
}

export const Route = createRootRoute({ component: Root });
