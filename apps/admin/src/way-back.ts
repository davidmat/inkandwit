/**
 * The page a person was going to when they had to sign in (#748, decision 1552). Its address goes
 * with the sign-in's state, in the portal's own cookie, and is followed after `/auth`. Only a page
 * of the portal is kept, so that the sign-in can never send a browser elsewhere.
 */

/** Longer than any address the portal writes. */
const LONGEST = 512;

/** Whether a route's pattern (`/reports/:id`) is the one of this path. */
const fits = (pattern: string, path: string) => {
  const [parts, asked] = [pattern.split("/"), path.split("/")];
  return (
    parts.length === asked.length &&
    parts.every((part, i) => (part.startsWith(":") ? asked[i] !== "" : part === asked[i]))
  );
};

/**
 * The address to go back to, or null for the Overview: a path of one of `pages`, the patterns of
 * the portal's pages, with its query but for what says what a change did (`done.ts`).
 */
export function wayBack(to: string | undefined, pages: readonly string[]): string | null {
  if (!to || to.length > LONGEST || !to.startsWith("/")) return null;
  const here = "https://portal.invalid";
  let url: URL;
  try {
    url = new URL(to, here);
  } catch {
    return null;
  }
  // "//elsewhere" and "/\elsewhere" are another site, and "/.//elsewhere" becomes one.
  if (url.origin !== here || url.pathname.startsWith("//")) return null;
  if (url.pathname === "/" || !pages.some((page) => fits(page, url.pathname))) return null;
  url.searchParams.delete("done");
  url.searchParams.delete("n");
  return `${url.pathname}${url.search}`;
}
