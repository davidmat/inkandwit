/**
 * The built web app in Chromium, for the service worker's tests (epic #131): builds the app,
 * serves a chosen build from a local server as Workers static assets do, and answers the API from
 * the screens' fixtures (`screens/demo-api.ts`) on another port, for the user the test signs in.
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { CONTRACT } from "@library/schema/contract";
import { type Browser, chromium, type Page } from "playwright";
import { build } from "vite";
import type { Api } from "../src/api";

const root = fileURLToPath(new URL("..", import.meta.url));

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const listen = (server: Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );

/** A route of the contract as a pattern: `/items/{id}` matches `/items/a1` with `["a1"]`. */
const ROUTES = CONTRACT.map((op) => ({
  op,
  pattern: new RegExp(`^${op.path.replace(/\{[^}]+\}/g, "([^/]+)")}$`),
}));

/** Operations whose method on the `Api` has another name. */
const ALIASES: Record<string, string> = {
  getLayout: "layout",
  getMedia: "media",
  getDraft: "draft",
  getEntry: "entry",
  getItemReport: "itemReport",
  endItemReport: "stopItemReport",
};

/** What the API answers where the `Api` hands the app only what is in it. */
const WRAPPED: Record<string, string> = {
  itemCollections: "collectionIds",
  setItemCollections: "collectionIds",
  getItemReport: "report",
  reportItem: "report",
};

export interface ApiCall {
  method: string;
  path: string;
  /** The request's `Idempotency-Key`, when it had one. */
  key?: string;
  body?: unknown;
  /** Answered with the kept answer of an earlier call with the same key. */
  replayed?: boolean;
  /** Refused because it was made for another account than the one signed in (`Library-User`). */
  otherUser?: boolean;
}

export interface BuiltApp {
  /** The web app's origin (localhost, a secure context, so the service worker registers). */
  origin: string;
  apiUrl: string;
  /** Which build the server answers with, by its name in `start`. */
  serve(name: string): void;
  /** Who the API says is signed in; null is signed out (401). */
  signIn(user: string | null): void;
  /** Every API call the server answered, in order. */
  calls: ApiCall[];
  /** Answers a route differently: return undefined to fall back to the fixtures. */
  answer?:
    | ((
        method: string,
        path: string,
      ) =>
        | {
            status: number;
            body: unknown;
            headers?: Record<string, string>;
            /** Holds the answer this long, for a test that acts while a request is out. */
            delayMs?: number;
          }
        | undefined)
    | undefined;
  browser: Browser;
  close(): Promise<void>;
}

async function buildApp(env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "library-built-"));
  const keep = { ...process.env };
  // Vitest sets NODE_ENV to "test"; a deploy builds for production, where the app registers.
  Object.assign(process.env, { NODE_ENV: "production" }, env);
  try {
    await build({
      root,
      configFile: join(root, "vite.config.ts"),
      logLevel: "error",
      build: { outDir: dir, emptyOutDir: true },
    });
  } finally {
    for (const key of ["NODE_ENV", ...Object.keys(env)]) {
      if (keep[key] === undefined) delete process.env[key];
      else process.env[key] = keep[key];
    }
  }
  return dir;
}

/**
 * What the build's `_headers` file puts on the answer for a path, as Workers static assets read
 * it: every rule that matches, in the order of the patterns' bytes, a `! ` line taking a header
 * of an earlier rule off, and a header named twice joined with a comma.
 */
export function headersOf(dir: string, path = "/"): Record<string, string> {
  const rules: Record<string, string[]> = {};
  let pattern = "";
  for (const line of readFileSync(join(dir, "_headers"), "utf8").split("\n")) {
    if (!line.trim()) continue;
    if (/^\s/.test(line)) rules[pattern] = [...(rules[pattern] ?? []), line.trim()];
    else pattern = line.trim();
  }
  const matches = (rule: string) =>
    rule.endsWith("*") ? path.startsWith(rule.slice(0, -1)) : path === rule;
  const headers: Record<string, string> = {};
  for (const rule of Object.keys(rules).filter(matches).sort()) {
    const lines = rules[rule] ?? [];
    for (const line of lines) if (line.startsWith("! ")) delete headers[line.slice(2)];
    for (const line of lines.filter((line) => !line.startsWith("! "))) {
      const [name = "", value = ""] = line.split(/: (.*)/s);
      headers[name] = name in headers ? `${headers[name]}, ${value}` : value;
    }
  }
  return headers;
}

/**
 * Starts the servers, builds each named variant (environment variables for `vite build`) and
 * launches Chromium.
 */
export async function startBuiltApp(
  variants: Record<string, Record<string, string>>,
  options: { pdf?: Uint8Array; fullChromium?: boolean } = {},
): Promise<BuiltApp> {
  // The fixtures' stand-in API reads the screen's state from localStorage when it loads.
  (globalThis as unknown as { localStorage: unknown }).localStorage ??= {
    getItem: (key: string) => (key === "screens.state" ? "ready" : null),
  };
  const { demoApi } = (await import("../screens/demo-api.ts")) as { demoApi: Api };
  const dirs: Record<string, string> = {};
  let served = Object.keys(variants)[0] ?? "";
  let user: string | null = "u1";
  let origin = "";

  const web = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname);
    const dir = dirs[served] ?? "";
    let file = normalize(join(dir, path === "/" ? "index.html" : path));
    let exists = file.startsWith(dir) && statSync(file, { throwIfNoEntry: false })?.isFile();
    if (!exists && !extname(path)) {
      file = join(dir, "index.html");
      exists = true;
    }
    if (!exists) return void response.writeHead(404).end();
    response.writeHead(200, {
      // The headers the build wrote, so every browser test runs under the app's own policy.
      ...headersOf(dir, path),
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "cache-control": "max-age=0, must-revalidate",
    });
    response.end(readFileSync(file));
  });

  const app: BuiltApp = {
    origin: "",
    apiUrl: "",
    serve: (name) => {
      served = name;
    },
    signIn: (id) => {
      user = id;
    },
    calls: [],
    browser: undefined as unknown as Browser,
    async close() {
      await app.browser?.close();
      web.close();
      api.close();
      for (const dir of Object.values(dirs)) rmSync(dir, { recursive: true, force: true });
    },
  };

  const keys = new Map<string, { status: number; text: string }>();
  const body = (request: IncomingMessage) =>
    new Promise<string>((resolve) => {
      let text = "";
      request.on("data", (chunk) => {
        text += chunk;
      });
      request.on("end", () => resolve(text));
    });

  const api = createServer(async (request, response) => {
    const headers = {
      "access-control-allow-origin": origin,
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": "content-type, idempotency-key, library-user, change-age",
      "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE",
      "content-type": "application/json",
      "access-control-expose-headers": "retry-after",
    };
    if (request.method === "OPTIONS") return void response.writeHead(204, headers).end();
    const url = new URL(request.url ?? "/", "http://x");
    const method = request.method ?? "GET";
    const text = await body(request);
    const key = request.headers["idempotency-key"];
    const entry: ApiCall = { method, path: url.pathname };
    if (typeof key === "string") entry.key = key;
    const json = (() => {
      try {
        return text ? (JSON.parse(text) as unknown) : undefined;
      } catch {
        return undefined;
      }
    })();
    // A file's bytes (an upload) are not JSON.
    if (json !== undefined) entry.body = json;
    app.calls.push(entry);
    // The API refuses a change made for another account than the session's (decision 526).
    const expected = request.headers["library-user"];
    if (typeof expected === "string" && expected !== user) {
      entry.otherUser = true;
      return void response
        .writeHead(401, headers)
        .end(JSON.stringify({ error: "signed in as someone else" }));
    }
    // The API keeps a key's answer (decision 485): a repeat gets it without a second change.
    const kept = typeof key === "string" ? keys.get(key) : undefined;
    if (kept) {
      entry.replayed = true;
      return void response.writeHead(kept.status, headers).end(kept.text);
    }
    const send = (status: number, value?: unknown, extra: Record<string, string> = {}) => {
      const out = value === undefined ? "" : JSON.stringify(value);
      if (typeof key === "string" && status < 500 && status !== 401 && !extra["retry-after"])
        keys.set(key, { status, text: out });
      response.writeHead(status, { ...headers, ...extra }).end(out);
    };
    const special = app.answer?.(method, url.pathname);
    if (special?.delayMs) await new Promise((resolve) => setTimeout(resolve, special.delayMs));
    if (special)
      return send(
        special.status,
        special.body,
        Object.fromEntries(
          Object.entries(special.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
        ),
      );
    if (url.pathname === "/auth/sign-out" && method === "POST") {
      user = null;
      return send(204);
    }
    if (url.pathname === "/health") return send(200, await demoApi.health());
    if (!user) return send(401, { error: "Sign in" });
    if (url.pathname === "/me")
      return send(200, { id: user, name: user === "u1" ? "Dana" : "Robin", admin: true });
    if (/^\/items\/[^/]+\/file$/.test(url.pathname) && options.pdf) {
      return void response
        .writeHead(200, { ...headers, "content-type": "application/pdf" })
        .end(Buffer.from(options.pdf));
    }
    // Anyone but the first user has an empty library: nothing of the fixtures is theirs.
    if (user !== "u1") {
      return url.pathname === "/items"
        ? send(200, { items: [], next: null })
        : send(404, { error: "Not found" });
    }
    for (const { op, pattern } of ROUTES) {
      if (op.method.toUpperCase() !== method) continue;
      const match = pattern.exec(url.pathname);
      if (!match) continue;
      const call = (demoApi as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[
        ALIASES[op.id] ?? op.id
      ];
      if (!call) return send(404, { error: `No fixture for ${op.id}` });
      const params = match.slice(1).map(decodeURIComponent);
      const rest = method === "GET" ? Object.fromEntries(url.searchParams) : json;
      try {
        const said = await call(...params, rest);
        const inside = WRAPPED[op.id];
        const value = inside ? { [inside]: said } : said;
        return send(value === undefined ? 204 : 200, value);
      } catch (error) {
        const status = (error as { status?: number }).status ?? 500;
        return send(status, { error: (error as Error).message });
      }
    }
    send(404, { error: "Not found" });
  });

  const webPort = await listen(web);
  const apiPort = await listen(api);
  origin = `http://localhost:${webPort}`;
  app.origin = origin;
  app.apiUrl = `http://127.0.0.1:${apiPort}`;
  for (const [name, env] of Object.entries(variants)) {
    dirs[name] = await buildApp({ VITE_API_URL: app.apiUrl, ...env });
  }
  app.browser = await chromium.launch(
    process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : // Notifications crash Playwright's headless shell: those tests take full Chromium.
        options.fullChromium
        ? { channel: "chromium" }
        : {},
  );
  return app;
}

/** Opens a page of the built app and waits until the service worker controls it. */
export async function openControlled(app: BuiltApp, path = "/") {
  const context = await app.browser.newContext();
  const page = await context.newPage();
  if (process.env.SW_DEBUG) page.on("console", (m) => console.log(m.text()));
  await page.goto(`${app.origin}${path}`);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  return { context, page };
}

export const commitOf = (page: Page) =>
  page.getAttribute('meta[name="library-commit"]', "content").then((c) => c ?? "");

/** Every URL kept in Cache Storage, by cache. */
export const cached = (page: Page) =>
  page.evaluate(async () => {
    const out: Record<string, string[]> = {};
    for (const key of await caches.keys()) {
      out[key] = (await (await caches.open(key)).keys()).map((r) => r.url);
    }
    return out;
  });
