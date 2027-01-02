/**
 * How a page with work under way is kept up to date (#763). It stays still: a page that loads
 * itself again takes the keyboard's place and a half-filled form with it. Whoever wants to watch
 * asks for it, and the address then says so (`?live=1`), until nothing is under way any more.
 */
import type { FC } from "hono/jsx";
import { minute } from "./format";

const EVERY_SECONDS = 10;

/** The address that keeps the page up to date. */
export const liveAt = (path: string) => `${path}?live=1`;

/** The page's refresh, if it was asked for and there is something to wait for. */
export const refreshOf = (path: string, live: boolean, busy: boolean) =>
  live && busy ? { refresh: `${EVERY_SECONDS};url=${liveAt(path)}` } : {};

/** When the page was drawn, and the ways to a newer one. */
export const Fresh: FC<{ path: string; live: boolean; busy: boolean }> = ({ path, live, busy }) => {
  const at = Date.now();
  return (
    <p class="muted drawn">
      As it was at <time datetime={new Date(at).toISOString()}>{minute(at)}</time>.{" "}
      {live && busy ? (
        <>
          It looks again every {EVERY_SECONDS} seconds.{" "}
          <a class="alone" href={path}>
            Stop
          </a>
        </>
      ) : (
        <>
          <a class="alone" href={path}>
            Look again
          </a>
          {busy ? (
            <>
              {" "}
              <a class="alone" href={liveAt(path)}>
                Keep this page up to date
              </a>
            </>
          ) : null}
        </>
      )}
    </p>
  );
};
