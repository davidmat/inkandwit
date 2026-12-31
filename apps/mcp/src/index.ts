/**
 * The MCP Worker (docs/architecture.md, "MCP"; decision 183): the remote MCP server and its OAuth
 * authorisation server, on their own host. It holds OAuth clients, grants and tokens (`OAUTH_KV`)
 * and no library data: it reads and adds to the library through the `LIBRARY` Service Binding to
 * the API Worker's `AssistantService`.
 */
import type { Health } from "@library/schema";
import { cleanLogs } from "@library/schema/logs";
import { routeOAuth } from "./oauth";

// No line of the log names a page or quotes a text (decision 1271).
cleanLogs();

/**
 * What every answer carries (decision 1085): an answer here is data for a program, never a page.
 * The sign-in pages set a policy of their own, which stays.
 */
const HEADERS = {
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000",
};

export async function handle(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const answer = await route(request, env, ctx);
  const headers = new Headers(answer.headers);
  for (const [name, value] of Object.entries(HEADERS))
    if (!headers.has(name)) headers.set(name, value);
  return new Response(answer.body, { status: answer.status, headers });
}

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/health" && request.method === "GET")
    return Response.json({
      status: "ok",
      commit: env.COMMIT,
      environment: env.ENVIRONMENT as Health["environment"],
    } satisfies Health);
  return (
    (await routeOAuth(request, env, ctx)) ?? Response.json({ error: "not found" }, { status: 404 })
  );
}

export default { fetch: handle } satisfies ExportedHandler<Env>;
