/**
 * The OAuth authorisation server for MCP clients (docs/architecture.md, "Identity" and "MCP";
 * decisions 65, 171 and 179), with Workers OAuth Provider 1.x.
 *
 * - The authorisation server's issuer is this Worker's origin. It serves discovery, the token
 *   endpoint and client registration (Client ID Metadata Documents, and Dynamic Client
 *   Registration for older clients); grants and tokens live in the `OAUTH_KV` namespace, stored as
 *   hashes.
 * - `/authorize` is ours. Who the owner is stays the identity service's answer: this Worker sends
 *   the browser to the API's `/assistant-sign-in`, which checks the Library session (signing the
 *   owner in on the web app first if needed) and comes back with a one-time ticket for this one
 *   request; the ticket is redeemed over the Service Binding. The consent page names the client,
 *   where access goes, and the scopes. Approving binds the grant to that one user.
 * - `/mcp` is the protected resource. Every request needs a token issued for it; the MCP server
 *   then acts only in the library of the user the token was issued to.
 */
import {
  AuthorizationError,
  CimdFetchError,
  type ConsentDescription,
  insufficientScope,
  OAuthAuthorizationServer,
  OAuthResourceServer,
} from "@cloudflare/workers-oauth-provider";
import { libraryOf, MCP_PATH, type McpProps, mcpHandler, SCOPES } from "./server";

/** The query parameter the API's sign-in hand-off returns its one-time ticket in. */
export const SIGN_IN_PARAM = "library_sign_in";

/** Every scope the authorisation server grants. */
const SCOPES_SUPPORTED = [SCOPES.read, SCOPES.write];

/**
 * What the consent page says a permission covers: every kind of thing its tools reach, which
 * `mcp.test.ts` holds it to (decision 1860).
 */
const SCOPE_TEXT: Record<string, string> = {
  [SCOPES.read]:
    "Search and read your library: items, tags, highlights, notes and Collections, your Encyclopedia and Bulletin, your Librarian's suggestions and your Feeds",
  [SCOPES.write]:
    "Add to your library: save, tag, highlight, add notes, add to Collections, accept suggestions, subscribe to Feeds, comment on Encyclopedia pages, which your Librarian may then revise, and ask your Librarian, which is written in your Chat and counts as your own use. It can never archive, dismiss or delete",
};

interface Servers {
  authorization: OAuthAuthorizationServer<Env>;
  resource: OAuthResourceServer<Env, McpProps>;
}

const servers = new Map<string, Servers>();

/** The MCP server's canonical resource: the URL clients connect to. */
export function mcpResource(env: Pick<Env, "MCP_ORIGIN">): string {
  return `${env.MCP_ORIGIN}${MCP_PATH}`;
}

/** The authorisation and resource servers for an environment (both fixed at construction). */
export function oauthServers(env: Env): Servers {
  let found = servers.get(env.MCP_ORIGIN);
  if (found) return found;
  const issuer = env.MCP_ORIGIN;
  const resource = mcpResource(env);
  const authorization = new OAuthAuthorizationServer<Env>({
    issuer,
    resources: [resource],
    scopesSupported: SCOPES_SUPPORTED,
    clientRegistrationEndpoint: "/oauth/register",
    clientIdMetadataDocumentEnabled: true,
    // An access token lasts an hour; a grant lives while the client keeps refreshing it, and ends
    // after 30 days unused.
    accessTokenTTL: 3600,
    refreshTokenIdleTTL: 30 * 24 * 3600,
  });
  found = {
    authorization,
    resource: new OAuthResourceServer<Env, McpProps>({
      resourceMetadata: {
        resource,
        authorization_servers: [issuer],
        resource_name: "Ink & Wit",
      },
      requiredScopes: SCOPES_SUPPORTED,
      validateToken: (env) => (resource, token) =>
        authorization.validateToken<McpProps>(resource, token, env),
      handler: {
        async fetch(request, env, ctx) {
          // Reading needs library:read; each tool that adds asks for library:write itself.
          if (!ctx.auth.scope.includes(SCOPES.read))
            return insufficientScope(ctx.auth, [SCOPES.read]);
          // A paused or removed member's tokens stop working at once.
          const library = libraryOf(env);
          if (!(await library.userActive(ctx.props.userId))) {
            // An account deleted for good leaves nothing here either: its grants are revoked,
            // so no client keeps one alive by refreshing it. A paused account's grants wait
            // for it to be resumed. A grant that is never used again ends by itself, 30 days
            // after its last use.
            const gone = await library.userGone(ctx.props.userId);
            if (gone) await forgetGrants(authorization, env, ctx.props.userId);
            return Response.json(
              {
                error: "invalid_token",
                error_description: gone ? "the account no longer exists" : "the account is paused",
              },
              { status: 401 },
            );
          }
          // A member's assistants together, a minute: fair use holds what the models cost, this
          // what a loop could ask (decision 1086).
          if (!(await env.CALL_LIMIT.limit({ key: ctx.props.userId })).success)
            return Response.json(
              { error: "too_many_requests", error_description: "Too many calls. Try later." },
              { status: 429, headers: { "Retry-After": "60" } },
            );
          return mcpHandler(env)(request, env, ctx);
        },
      },
    }),
  };
  servers.set(env.MCP_ORIGIN, found);
  return found;
}

/** Revokes every grant, and with it every token, this Worker holds for a user. */
async function forgetGrants(
  authorization: OAuthAuthorizationServer<Env>,
  env: Env,
  userId: string,
): Promise<void> {
  const oauth = authorization.getOAuthApi(env);
  let cursor: string | undefined;
  do {
    const page = await oauth.listUserGrants(userId, cursor ? { cursor } : undefined);
    for (const grant of page.items) await oauth.revokeGrant(grant.id, userId);
    cursor = page.cursor;
  } while (cursor);
}

/** Answers OAuth and MCP requests. Returns null for every other path. */
export async function routeOAuth(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (pathname === "/authorize") return authorize(request, env);
  // Anyone may register a client, and each registration is kept: a few a minute per address
  // is plenty for a person adding a connector (#281, decision 707).
  // Cloudflare's edge always names the address; a request without it (wrangler dev, the
  // conformance run) is not from the internet and is not counted in one shared bucket.
  const address = request.headers.get("CF-Connecting-IP");
  if (pathname === "/oauth/register" && request.method === "POST" && address) {
    const { success } = await env.REGISTER_LIMIT.limit({ key: address });
    if (!success)
      return Response.json(
        { error: "too_many_requests", error_description: "Too many registrations. Try later." },
        { status: 429, headers: { "Retry-After": "60" } },
      );
  }
  if (pathname === MCP_PATH || pathname.startsWith("/.well-known/oauth-protected-resource"))
    return oauthServers(env).resource.fetch(request, env, ctx);
  if (
    pathname.startsWith("/oauth/") ||
    pathname.startsWith("/.well-known/oauth-authorization-server")
  )
    return oauthServers(env).authorization.fetch(request, env, ctx);
  return null;
}

/**
 * The Riso look (decision 194, docs/design/riso-tokens.json), inline because these pages allow no
 * other style source. The web fonts are not served here, so the system font stands in. A button's
 * type is set a property at a time: the shorthand `font: 600 15px/1 inherit` is no valid value,
 * so the browser dropped it and drew Allow and Deny in its own small type.
 */
const RISO = `:root{--paper:#fafafa;--raised:#ffffff;--ink:#141414;--muted:#6b6b6b;--line:#141414;--control:#858585;--pink:#ff7fb6;--on-pink:#141414;--danger:#c4271f;--focus:#d6337a;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--paper:#121212;--raised:#1c1c1c;--ink:#f2f2f2;--muted:#a6a6a6;--line:#f2f2f2;--control:#808080;--danger:#ff8a7a;--focus:#ff9cc8;color-scheme:dark}}
body{background:var(--paper);color:var(--ink);font:16px/1.5 "Bricolage Grotesque",system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem}
h1{font-size:28px;line-height:1.15;letter-spacing:-.01em;text-shadow:3px 2px 0 var(--pink)}
.box{background:var(--raised);border:2px solid var(--line);border-radius:14px;box-shadow:3px 3px 0 var(--line);padding:1rem;margin:1rem 0}
.box>:first-child{margin-top:0}.box>:last-child{margin-bottom:0}
.warn{border-color:var(--danger);box-shadow:3px 3px 0 var(--danger)}
ul{display:grid;gap:.6rem;list-style:none;margin:.75rem 0;padding:0}
li label{align-items:flex-start;display:flex;gap:.6rem}
button{font-family:inherit;font-size:15px;font-weight:600;line-height:1;min-height:44px;padding:0 18px;margin-right:.5rem;border:2px solid var(--control);border-radius:999px;background:transparent;color:var(--ink);cursor:pointer}
button[value=approve]{background:var(--pink);border-color:var(--pink);color:var(--on-pink)}
button:focus-visible,input:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
input[type=checkbox]{accent-color:var(--pink);flex:none;height:20px;margin:2px 0 0;width:20px}`;

const html = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/**
 * The CSP source for where a submitted form may end up. Browsers check `form-action` against every
 * redirect after the submission too, so the consent form must also allow the client's callback:
 * without it, Allow's redirect to the app is cancelled, the page just sits there, and pressing
 * again finds the one-time consent already used (issue #232).
 */
export function formActionSource(redirectUri: string): string {
  const target = new URL(redirectUri);
  return target.protocol === "http:" || target.protocol === "https:"
    ? target.origin
    : target.protocol;
}

function page(
  title: string,
  body: string,
  status = 200,
  headers = new Headers(),
  formTargets: string[] = [],
): Response {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  // Nothing on these pages may be framed or run scripts; the consent helpers add their own headers.
  headers.set(
    "Content-Security-Policy",
    `default-src 'none'; style-src 'unsafe-inline'; form-action ${["'self'", ...formTargets].join(" ")}; frame-ancestors 'none'`,
  );
  headers.set("X-Frame-Options", "DENY");
  // The page's address carries a sign-in ticket: never send it on.
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${html(title)}</title>
<style>${RISO}</style></head><body>${body}</body></html>`,
    { status, headers },
  );
}

/** What the consent page shows: who asks, where access goes, and what it may do. */
export function consentPage(
  details: ConsentDescription,
  form: { handle: string; ticket: string; request: string },
  userName: string,
): string {
  const name = html(details.clientName);
  const origin = details.clientDomain
    ? `Published by <strong>${html(details.clientDomain)}</strong>.`
    : "This app registered itself, so its name is not verified.";
  const local = details.redirectIsLoopback
    ? `<p class="box warn"><strong>This sends access to an app on your computer.</strong> Continue only if you just started connecting from it.</p>`
    : "";
  const requested = new Set(details.scope.length ? details.scope : SCOPES_SUPPORTED);
  const scopes = SCOPES_SUPPORTED.filter((scope) => requested.has(scope))
    .map((scope) =>
      scope === SCOPES.read
        ? // Reading is what a connection is: its box is ticked and cannot be changed, so both
          // lines carry the same mark (a bullet stood beside a bullet with a box).
          `<li><label><input type="checkbox" checked disabled> ${html(SCOPE_TEXT[scope] ?? scope)}</label><input type="hidden" name="scope" value="${html(scope)}"></li>`
        : `<li><label><input type="checkbox" name="scope" value="${html(scope)}" checked> ${html(SCOPE_TEXT[scope] ?? scope)}</label></li>`,
    )
    .join("");
  return `<h1>Connect ${name} to Ink &amp; Wit?</h1>
<p>Signed in as <strong>${html(userName)}</strong>. ${origin}</p>
<p>Access will be sent to <strong>${html(details.redirectHost)}</strong>.</p>
${local}
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${html(form.handle)}">
<input type="hidden" name="${SIGN_IN_PARAM}" value="${html(form.ticket)}">
<input type="hidden" name="request" value="${html(form.request)}">
<div class="box"><p>${name} will be able to:</p><ul>${scopes}</ul>
<p>Everything it changes appears in your activity log, where you can undo it.</p></div>
<p><button name="decision" value="approve">Allow</button><button name="decision" value="deny">Deny</button></p>
</form>`;
}

/** The authorisation request a ticket belongs to: this request's URL without the ticket. */
function withoutTicket(url: string): URL {
  const request = new URL(url);
  request.searchParams.delete(SIGN_IN_PARAM);
  return request;
}

function parsedUrl(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** Whether an authorisation request's URL asks for what the approved request does. */
function sameRequest(
  url: URL,
  approved: {
    clientId: string;
    redirectUri: string;
    state: string;
    codeChallenge?: string;
    codeChallengeMethod?: string;
    resource?: string | string[];
  },
): boolean {
  const param = (name: string) => url.searchParams.get(name) ?? "";
  const resource = Array.isArray(approved.resource) ? approved.resource[0] : approved.resource;
  return (
    param("client_id") === approved.clientId &&
    param("redirect_uri") === approved.redirectUri &&
    param("state") === (approved.state ?? "") &&
    param("code_challenge") === (approved.codeChallenge ?? "") &&
    (param("code_challenge_method") || "plain") === (approved.codeChallengeMethod ?? "plain") &&
    param("resource") === (resource ?? "")
  );
}

/** Sends the browser to the API, which signs the owner in and comes back with a ticket. */
function signInFirst(env: Env, request: URL): Response {
  const handOff = new URL("/assistant-sign-in", env.API_ORIGIN);
  handOff.searchParams.set("continue", request.href);
  return Response.redirect(handOff.href, 302);
}

/** The authorisation endpoint: sign-in hand-off, consent, and completing the grant. */
async function authorize(request: Request, env: Env): Promise<Response> {
  const oauth = oauthServers(env).authorization.getOAuthApi(env);
  const library = libraryOf(env);
  try {
    if (request.method === "GET") {
      const authRequest = await oauth.parseAuthRequest(request);
      const ticket = new URL(request.url).searchParams.get(SIGN_IN_PARAM);
      const original = withoutTicket(request.url);
      const user = ticket ? await library.signIn(ticket, original.href, false) : null;
      // Not signed in here yet, or the ticket expired: ask the identity service (decision 183).
      if (!user) return signInFirst(env, original);
      const details = await oauth.describeConsent(authRequest);
      const consent = await oauth.beginConsent(authRequest);
      return page(
        `Connect ${details.clientName}`,
        consentPage(
          details,
          { handle: consent.handle, ticket: ticket ?? "", request: original.href },
          user.name,
        ),
        200,
        consent.headers,
        [formActionSource(details.redirectUri)],
      );
    }
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const form = await request.formData().catch(() => null);
    if (!form) return new Response("A form was expected.", { status: 400 });
    const handle = String(form.get("handle") ?? "");
    const ticket = String(form.get(SIGN_IN_PARAM) ?? "");
    const ticketed = parsedUrl(String(form.get("request") ?? ""));
    if (form.get("decision") !== "approve") {
      // A denied ticket is spent too, so it cannot be used for another request (#245).
      if (ticketed) await library.signIn(ticket, ticketed.href, true);
      const denied = await oauth.denyConsent(request, handle);
      denied.headers.set("Location", denied.redirectTo);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const chosen = form.getAll("scope").map(String);
    const scope = SCOPES_SUPPORTED.filter((s) => chosen.includes(s));
    if (!scope.includes(SCOPES.read)) scope.unshift(SCOPES.read);
    const approved = await oauth.approveConsent(request, handle, { scope });
    // The ticket was issued for one authorisation request: it must be the one being approved, in
    // every parameter that decides where the code goes and who can redeem it (#245).
    if (!ticketed || !sameRequest(ticketed, approved.request))
      throw new AuthorizationError("access_denied", {
        description: "This sign-in was for another request.",
      });
    const user = await library.signIn(ticket, ticketed.href, true);
    // The ticket expired while the page was open: sign in again rather than refuse.
    if (!user) return signInFirst(env, ticketed);
    const client = await oauth.lookupClient(approved.request.clientId);
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: user.userId,
      metadata: { clientName: client?.clientName ?? approved.request.clientId },
      scope: approved.request.scope,
      props: {
        userId: user.userId,
        clientName: client?.clientName ?? approved.request.clientId,
      } satisfies McpProps,
    });
    approved.headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo)
      return Response.redirect(error.redirectTo, 302);
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      const message =
        error instanceof AuthorizationError ? error.description : "This app could not be verified.";
      return page(
        "Could not connect",
        `<h1>Could not connect</h1><p>${html(message)}</p><p>Start connecting again from the app.</p>`,
        400,
      );
    }
    throw error;
  }
}
