/**
 * What every request to the portal must pass and what every answer carries (decision 762).
 *
 * The portal shares its site (`inkandwit.app`) with the web app, which shows pages from the open
 * web, so `SameSite` cookies say nothing about a request from there. What does: the browser's own
 * account of where a request came from. A change is taken only from the portal's own pages
 * (`Origin`, and `Sec-Fetch-Site` where the browser sends it), and a read from elsewhere only as a
 * person's navigation to a page, never as a fetch, a frame, an image or a script.
 *
 * The pages run no script at all, and the policy says so: nothing but the portal's own stylesheet
 * and font loads, no form posts anywhere else, and no other page can frame or open a handle on
 * these.
 */
import type { MiddlewareHandler } from "hono";

export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  // Not "no-referrer": under it a browser posts a form with `Origin: null`, and the portal would
  // refuse its own forms. "same-origin" names the portal to itself and tells every other site,
  // the app and the bench included, nothing.
  "Referrer-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "no-store",
};

/** Why a request is refused before anything looks at its session, or null when it may go on. */
export function refusal(
  request: Request,
  ownOrigin: string,
): { status: 403 | 405; why: string } | null {
  const method = request.method;
  if (method !== "GET" && method !== "HEAD" && method !== "POST")
    return { status: 405, why: "Method not allowed." };
  const site = request.headers.get("Sec-Fetch-Site");
  if (method === "POST") {
    // A browser always says where a form was posted from. No Origin: not one of these pages.
    if (request.headers.get("Origin") !== ownOrigin || (site !== null && site !== "same-origin"))
      return { status: 403, why: "Cross-site request refused." };
    return null;
  }
  // A read from this origin, or typed into the address bar, or by a client that is no browser.
  if (site === null || site === "same-origin" || site === "none") return null;
  // From another origin: only a person's navigation to a page, such as the link from the app or
  // the way back from signing in.
  const navigation =
    request.headers.get("Sec-Fetch-Mode") === "navigate" &&
    request.headers.get("Sec-Fetch-Dest") === "document";
  return navigation ? null : { status: 403, why: "Cross-site request refused." };
}

/** Refuses what `refusal` names and puts the headers on every answer, an error's too. */
export const secure: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const refused = refusal(c.req.raw, new URL(c.env.ADMIN_ORIGIN).origin);
  if (refused) {
    c.res = c.text(refused.why, refused.status);
  } else {
    await next();
  }
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.res.headers.set(name, value);
};
