import { createFileRoute, useRouter, useRouterState } from "@tanstack/react-router";
import { useMemo } from "react";
import { api } from "../config";
import { PeriodicalsPage } from "../Periodicals";
import { readPlace, rememberedView } from "../periodicals-place";

/**
 * Feeds and its lists and entries (decision 453). One page stays mounted for all of them,
 * so opening an entry keeps the list and its scroll; the child routes only name the addresses.
 */
export const Route = createFileRoute("/periodicals")({
  component: function PeriodicalsRoute() {
    const pathname = useRouterState({ select: (s) => s.location.pathname });
    const search = useRouterState({ select: (s) => s.location.searchStr });
    const router = useRouter();
    const place = useMemo(() => readPlace(pathname, search, rememberedView()), [pathname, search]);
    return (
      <PeriodicalsPage
        api={api}
        place={place}
        navigate={(href, options) =>
          void router.navigate({
            href,
            resetScroll: !options?.keepScroll,
            replace: !!options?.replace,
          })
        }
      />
    );
  },
});
