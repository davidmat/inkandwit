/**
 * MCP conformance check (roadmap, milestone 10; decisions 173 and 183). Runs the official MCP
 * conformance suite, `@modelcontextprotocol/conformance`, against the MCP Worker and the API
 * Worker running locally, joined by the MCP Worker's Service Binding:
 *
 * 1. starts both with `wrangler dev --local`, the API with a fresh local state, migrated, and one
 *    signed-in user;
 * 2. authorises a client the way an MCP client does: registers it, opens the consent page through
 *    the API's sign-in hand-off with the user's session, approves it and exchanges the code (PKCE)
 *    for an access token;
 * 3. runs the authorisation-server scenarios against the issuer, the authorisation code grant
 *    driven through the consent page;
 * 4. runs the server scenarios that apply to an application server, at the current revision
 *    (2026-07-28) and at 2025-11-25 for older clients, through a local proxy that adds the token;
 * 5. calls a reading and an adding tool, which proves the binding reaches the library and the
 *    change lands in the activity log.
 *
 * The scenarios left out call fixture tools, prompts and resources that only the suite's
 * reference server has (`test_image_content`, `test_simple_prompt` and the like). Checks inside the
 * scenarios run that need such fixtures are listed, with reasons, in mcp-conformance-baseline.yml.
 *
 * Usage: node scripts/mcp-conformance.ts. Needs ports 8787 (the API's local origin), 8788 (the MCP
 * Worker's), 8789 and 8790 free.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const API = "http://localhost:8787";
const MCP = "http://localhost:8788";
const PROXY_PORT = 8789;
const CALLBACK_PORT = 8790;
const apiDir = new URL("../apps/api/", import.meta.url).pathname;
const mcpDir = new URL("../apps/mcp/", import.meta.url).pathname;
const conformanceBin = new URL("./node_modules/.bin/conformance", import.meta.url).pathname;
const baseline = new URL("./mcp-conformance-baseline.yml", import.meta.url).pathname;

/** Server scenarios that apply to any MCP server, by revision. */
export const SERVER_SCENARIOS: Record<string, string[]> = {
  "2026-07-28": [
    "server-stateless",
    "tools-list",
    "dns-rebinding-protection",
    "caching",
    "input-required-result-unsupported-methods",
  ],
  "2025-11-25": ["server-initialize", "tools-list", "dns-rebinding-protection"],
};

const base64url = (bytes: Buffer) => bytes.toString("base64url");
const sha256 = (text: string) => createHash("sha256").update(text).digest();

function wrangler(args: string[], state: string): string {
  return execFileSync("pnpm", ["exec", "wrangler", ...args, "--local", "--persist-to", state], {
    // Wrangler prints a table for each migration: together more than Node's default of 1 MB.
    maxBuffer: 64 * 1024 * 1024,
    cwd: apiDir,
    encoding: "utf8",
  });
}

/** One user with a session, written straight into the local database. */
function seedUser(state: string): string {
  const token = base64url(randomBytes(32));
  const hash = sha256(token).toString("hex");
  const [user, invite, at] = [randomUUID(), randomUUID(), Date.now()];
  wrangler(
    [
      "d1",
      "execute",
      "DB",
      "--command",
      [
        `INSERT INTO invites (id, token_hash, created_at, expires_at, used_at, used_by) VALUES ('${invite}', '${hash}-invite', ${at}, ${at + 1}, ${at}, '${user}')`,
        `INSERT INTO users (id, name, invite_id, created_at, updated_at) VALUES ('${user}', 'Conformance', '${invite}', ${at}, ${at})`,
        `INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${hash}', '${user}', ${at}, ${at + 3_600_000})`,
      ].join("; "),
    ],
    state,
  );
  return `__Host-session=${token}`;
}

async function waitFor(url: string, child: ChildProcess) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error("wrangler dev exited");
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${url} did not answer`);
}

/** Registers a public client with this redirect URI (Dynamic Client Registration). */
async function register(redirectUri: string): Promise<string> {
  const response = await fetch(`${MCP}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "MCP conformance",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: "native",
    }),
  });
  if (!response.ok) throw new Error(`registration failed: ${response.status}`);
  return ((await response.json()) as { client_id: string }).client_id;
}

/** Follows one redirect, as a browser would, sending the session cookie only to the API. */
async function follow(response: Response, cookie: string): Promise<Response> {
  const location = response.headers.get("Location");
  if (response.status !== 302 || !location) return response;
  const headers: Record<string, string> = location.startsWith(API) ? { Cookie: cookie } : {};
  return fetch(location, { headers, redirect: "manual" });
}

/**
 * Opens the consent page as the signed-in user, through the API's sign-in hand-off, and approves
 * it. Returns the client's callback URL.
 */
export async function approve(authorizationUrl: string, cookie: string): Promise<string> {
  const handOff = await fetch(authorizationUrl, { redirect: "manual" });
  const shown = await follow(await follow(handOff, cookie), cookie);
  const page = await shown.text();
  const field = (name: string) =>
    new RegExp(`name="${name}" value="([^"]+)"`).exec(page)?.[1]?.replaceAll("&#38;", "&");
  const handle = field("handle");
  if (!handle) throw new Error(`no consent page (${shown.status}): ${page.slice(0, 200)}`);
  const consentCookie = shown.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const form = new URLSearchParams({
    handle,
    library_sign_in: field("library_sign_in") ?? "",
    request: field("request") ?? "",
    decision: "approve",
  });
  form.append("scope", "library:read");
  form.append("scope", "library:write");
  const sent = await fetch(`${MCP}/authorize`, {
    method: "POST",
    headers: {
      Cookie: consentCookie,
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: MCP,
    },
    body: form,
    redirect: "manual",
  });
  const location = sent.headers.get("Location");
  if (sent.status !== 302 || !location) throw new Error(`consent not accepted: ${sent.status}`);
  return location;
}

/** The whole authorisation code flow with PKCE, as an MCP client does it. */
async function accessToken(cookie: string): Promise<string> {
  const redirectUri = "http://127.0.0.1:1/callback";
  const clientId = await register(redirectUri);
  const verifier = base64url(randomBytes(32));
  const authorize = new URL(`${MCP}/authorize`);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: base64url(sha256(verifier)),
    code_challenge_method: "S256",
    state: "conformance",
    scope: "library:read library:write",
    resource: `${MCP}/mcp`,
  }).toString();
  const callback = new URL(await approve(authorize.href, cookie));
  const code = callback.searchParams.get("code");
  if (!code) throw new Error(`no code: ${callback.href}`);
  const response = await fetch(`${MCP}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
      resource: `${MCP}/mcp`,
    }),
  });
  const body = (await response.json()) as { access_token?: string };
  if (!body.access_token) throw new Error(`no token: ${JSON.stringify(body)}`);
  return body.access_token;
}

/** Hosts that name this machine, which the proxy sends on as the MCP Worker's own host. */
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/**
 * Forwards to the MCP Worker with the access token added. A local Host becomes the Worker's own
 * (it answers only for its canonical resource); any other
 * Host is sent on unchanged, so DNS rebinding protection is tested against the Worker itself.
 */
function proxy(token: string): Server {
  return createServer((incoming, outgoing) => {
    const host = incoming.headers.host ?? "";
    const headers = {
      ...incoming.headers,
      host: LOCAL_HOST.test(host) ? "localhost:8788" : host,
      authorization: `Bearer ${token}`,
    };
    const forward = httpRequest(
      { host: "localhost", port: 8788, method: incoming.method, path: incoming.url, headers },
      (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(outgoing);
      },
    );
    forward.on("error", () => outgoing.destroy());
    incoming.pipe(forward);
  }).listen(PROXY_PORT);
}

/** One JSON-RPC call to the MCP server through the proxy (stateless, MCP 2026-07-28). */
async function callTool(name: string, args: Record<string, unknown>) {
  const response = await fetch(`http://localhost:${PROXY_PORT}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-11-25",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const text = await response.text();
  const json = text.startsWith("{") ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? "{}");
  return { status: response.status, body: JSON.parse(json) as { result?: { isError?: boolean } } };
}

/**
 * Calls a reading tool and an adding tool, which only work when the MCP Worker reaches the API's
 * AssistantService; then finds the save in the activity log. Returns what failed, or null.
 */
async function libraryReached(state: string): Promise<string | null> {
  const read = await callTool("list_collections", {});
  if (read.status !== 200 || !read.body.result || read.body.result.isError)
    return `list_collections answered ${read.status} ${JSON.stringify(read.body)}`;
  const saved = await callTool("save", { url: "https://example.com/conformance" });
  if (saved.status !== 200 || !saved.body.result || saved.body.result.isError)
    return `save answered ${saved.status} ${JSON.stringify(saved.body)}`;
  const logged = wrangler(
    [
      "d1",
      "execute",
      "DB",
      "--json",
      "--command",
      "SELECT COUNT(*) AS n FROM activities WHERE role = 'assistant' AND action = 'save'",
    ],
    state,
  );
  return logged.includes('"n": 1') ? null : `the save is not in the activity log: ${logged}`;
}

/** Runs the suite; resolves with its exit code. `onLine` sees its output as it comes. */
function conformance(args: string[], onLine: (line: string) => void = () => {}): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(conformanceBin, args, { stdio: ["ignore", "pipe", "inherit"] });
    let rest = "";
    child.stdout.on("data", (chunk: Buffer) => {
      process.stdout.write(chunk);
      const lines = (rest + chunk.toString()).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) onLine(line);
    });
    child.on("close", (code) => resolve(code ?? 1));
  });
}

async function main() {
  const state = mkdtempSync(join(tmpdir(), "library-mcp-"));
  // Both Workers find each other through a dev registry of their own.
  const registry = mkdtempSync(join(tmpdir(), "library-registry-"));
  const devEnv = { ...process.env, WRANGLER_REGISTRY_PATH: registry };
  const devs: ChildProcess[] = [];
  let server: Server | null = null;
  const failed: string[] = [];
  try {
    wrangler(["d1", "migrations", "apply", "DB"], state);
    const cookie = seedUser(state);
    const api = spawn(
      "pnpm",
      ["exec", "wrangler", "dev", "--local", "--port", "8787", "--persist-to", state],
      { cwd: apiDir, stdio: "ignore", detached: true, env: devEnv },
    );
    devs.push(api);
    await waitFor(`${API}/health`, api);
    const mcp = spawn(
      "pnpm",
      ["exec", "wrangler", "dev", "--local", "--port", "8788", "--persist-to", state],
      { cwd: mcpDir, stdio: "ignore", detached: true, env: devEnv },
    );
    devs.push(mcp);
    await waitFor(`${MCP}/health`, mcp);
    const token = await accessToken(cookie);
    server = proxy(token);

    // Both authorisation-server scenarios: discovery, then the authorisation code grant, which
    // prints the authorisation URL and waits for the browser to come back to its callback.
    const callback = `http://127.0.0.1:${CALLBACK_PORT}/callback`;
    const authorization = await conformance(
      [
        "authorization",
        "--url",
        MCP,
        "--client-id",
        await register(callback),
        "--resource",
        `${MCP}/mcp`,
        "--port",
        String(CALLBACK_PORT),
      ],
      (line) => {
        if (!line.startsWith(`${MCP}/authorize?`)) return;
        approve(line.trim(), cookie)
          .then((location) => fetch(location))
          .catch((error: Error) => console.error(`consent failed: ${error.message}`));
      },
    );
    if (authorization !== 0) failed.push("authorization server");

    for (const [revision, scenarios] of Object.entries(SERVER_SCENARIOS))
      for (const scenario of scenarios) {
        const code = await conformance([
          "server",
          "--url",
          `http://localhost:${PROXY_PORT}/mcp`,
          "--scenario",
          scenario,
          "--spec-version",
          revision,
          "--expected-failures",
          baseline,
        ]);
        if (code !== 0) failed.push(`${scenario} (${revision})`);
      }

    const reached = await libraryReached(state);
    if (reached) failed.push(`the library through the Service Binding: ${reached}`);
  } finally {
    server?.close();
    for (const dev of devs) if (dev.pid) process.kill(-dev.pid, "SIGTERM");
    rmSync(state, { recursive: true, force: true });
    rmSync(registry, { recursive: true, force: true });
  }
  if (failed.length) {
    console.error(`\nMCP conformance failed: ${failed.join(", ")}`);
    process.exit(1);
  }
  console.log(
    "\nMCP conformance: passed (exceptions, with reasons, in mcp-conformance-baseline.yml).",
  );
}

if (import.meta.main) {
  await main();
}
