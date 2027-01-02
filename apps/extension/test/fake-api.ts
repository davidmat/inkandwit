/**
 * A stand-in for the Library API for the extension's browser tests. It keeps its data in memory
 * but uses the real extractor and the real text model and anchoring, as the API Worker does, so
 * what the extension sends is processed as in production. The API's own behaviour (sessions,
 * scoping, D1) is tested in apps/api.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extract } from "@library/extractor";
import { anchor, anchorIgnoringWhitespace, contentText, describe } from "@library/reader/text";
import {
  type Block,
  type Collection,
  CreateCapture,
  EXTENSION_CONNECTED_MESSAGE,
  EXTENSION_SIGN_IN_MESSAGE,
  type Highlight,
  itemTypeForUrl,
  type Note,
  type Shelf,
} from "@library/schema";

export interface StoredItem {
  id: string;
  type: string;
  url: string;
  shelf: Shelf;
  html: string | undefined;
  title: string | null;
  blocks: Block[];
  extractor: { name: string; version: string };
}

export interface RecordedRequest {
  method: string;
  path: string;
  origin: string | undefined;
  /** The `Authorization` and `Cookie` headers, as sent. */
  authorization: string | undefined;
  cookie: string | undefined;
  body: unknown;
}

export class FakeApi {
  readonly requests: RecordedRequest[] = [];
  readonly items = new Map<string, StoredItem>();
  readonly highlights: Highlight[] = [];
  readonly notes: Note[] = [];
  readonly collections: Collection[] = [];
  /** What `GET /collections?for=` suggests. */
  suggested: string[] = [];
  /** While set, no Collection can be made: the API answers that it is unavailable. */
  refuseCollections = false;
  readonly memberships = new Map<string, string[]>();
  /** Captures the extension sent (decision 217). */
  readonly captures: { itemId: string; body: CreateCapture }[] = [];
  /** How many capture requests answer 409 first, as for a page still being processed. */
  capturesBusy = 0;
  /** How long `POST /notes`, `PATCH /notes/:id` and `GET /changes` wait before answering, as on a slow connection. */
  slowMs = 0;
  /** How long `POST /items` and the calls for the card's Collections wait (#778). */
  saveMs = 0;
  collectionsMs = 0;
  /** How many highlight requests answer 409 first, as for a page still being processed. */
  highlightsBusy = 0;
  /** While set, no call is answered: the connection drops, as with no network. */
  down = false;
  /** While set, every call to the API gets this answer, as from something in front of it. */
  broken: { status: number; body: string } | null = null;
  /**
   * As the API (decision 507): with `requireSession`, a call needs the bearer token of a session
   * made by exchanging a code from the sign-in hand-off. Off by default, for the tests that are
   * not about connecting.
   */
  requireSession = false;
  /** What `DELETE /extension/sessions` answers (#240). */
  endSessionStatus = 204;
  /** While set, no code is exchanged for a session. */
  refuseCodes = false;
  readonly sessions = new Set<string>();
  private readonly codes = new Map<string, string>();
  /** Static files served under /static/ (the reader harness). */
  readonly files = new Map<string, { type: string; body: string }>();
  private readonly server: Server;
  private nextId = 1;
  url = "";

  constructor() {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((error: Error) => send(res, 500, { error: error.message }));
    });
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this.url;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  id(prefix: string): string {
    return `${prefix}-${this.nextId++}`;
  }

  addCollection(name: string): Collection {
    const collection = {
      id: this.id("collection"),
      name,
      notForPublication: false,
      createdAt: 0,
      updatedAt: 0,
    };
    this.collections.push(collection);
    return collection;
  }

  /** Requests the extension made (the harness's own requests have no extension origin). */
  extensionRequests(method: string, path: RegExp): RecordedRequest[] {
    return this.requests.filter(
      (r) =>
        r.method === method && path.test(r.path) && r.origin?.startsWith("chrome-extension://"),
    );
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.url);
    const path = url.pathname;
    const method = req.method ?? "GET";
    const raw = await new Promise<string>((resolve) => {
      let data = "";
      req.on("data", (chunk) => {
        data += chunk;
      });
      req.on("end", () => resolve(data));
    });
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
    const origin = req.headers.origin;
    this.requests.push({
      method,
      path: path + url.search,
      origin,
      authorization: req.headers.authorization,
      cookie: req.headers.cookie,
      body,
    });

    // The API's CORS headers for the extension, which has no host permission (decision 507).
    if (origin?.startsWith("chrome-extension://")) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      if (method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Methods": "GET,HEAD,PUT,POST,DELETE,PATCH",
          "Access-Control-Allow-Headers": req.headers["access-control-request-headers"] ?? "",
        });
        res.end();
        return;
      }
    }

    const isFile = this.files.has(path);
    if (this.down && !isFile) {
      req.socket.destroy();
      return;
    }
    if (this.broken && !isFile) {
      res.writeHead(this.broken.status, { "Content-Type": "text/html" });
      res.end(this.broken.body);
      return;
    }
    const file = this.files.get(path);
    if (file) {
      res.writeHead(200, { "Content-Type": file.type });
      res.end(file.body);
      return;
    }

    // The sign-in hand-off: a page that posts a one-time code to the extension's page.
    if (method === "GET" && path === "/extension-sign-in") {
      const target = `chrome-extension://${url.searchParams.get("extension")}`;
      const code = this.id("code");
      this.codes.set(code, target);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><title>Connect</title><p id="status">Connecting…</p><script>
        addEventListener("message", (event) => {
          if (event.origin === ${JSON.stringify(target)} && event.data.type === ${JSON.stringify(EXTENSION_CONNECTED_MESSAGE)})
            document.getElementById("status").textContent = event.data.connected ? "Connected" : "Not connected";
        });
        window.opener.postMessage(${JSON.stringify({ type: EXTENSION_SIGN_IN_MESSAGE, code })}, ${JSON.stringify(target)});
      </script>`);
      return;
    }
    if (method === "POST" && path === "/extension/sessions") {
      const code = String((body as { code?: string } | undefined)?.code);
      const madeFor = this.codes.get(code);
      this.codes.delete(code);
      if (this.refuseCodes || !madeFor || madeFor !== origin)
        return send(res, 403, { error: "This code is not valid." });
      const token = `token-${this.id("session")}-${"x".repeat(20)}`;
      this.sessions.add(token);
      return send(res, 201, { token, expiresAt: Date.now() + 3600_000 });
    }
    if (method === "DELETE" && path === "/extension/sessions") {
      const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
      if (this.endSessionStatus !== 204) return send(res, this.endSessionStatus, { error: "no" });
      if (token) this.sessions.delete(token);
      res.writeHead(204);
      res.end();
      return;
    }
    if (this.requireSession) {
      const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
      if (!token || !this.sessions.has(token)) return send(res, 401, { error: "sign in first" });
    }

    if (method === "GET" && path === "/me") return send(res, 200, { id: "user-1", name: "Ada" });

    const shelfOf = path.match(/^\/items\/([^/]+)\/shelf$/);
    if (method === "PUT" && shelfOf) {
      const item = this.items.get(shelfOf[1] as string);
      if (!item) return send(res, 404, { error: "not found" });
      item.shelf = (body as { shelf: Shelf }).shelf;
      return send(res, 200, item);
    }
    const collectionsOf = path.match(/^\/items\/([^/]+)\/collections$/);
    const contentOf = path.match(/^\/items\/([^/]+)\/content$/);
    const highlightsOf = path.match(/^\/items\/([^/]+)\/highlights$/);
    const itemPath = path.match(/^\/items\/([^/]+)$/);
    const capturesOf = path.match(/^\/items\/([^/]+)\/captures$/);
    if (method === "POST" && capturesOf) {
      const item = this.items.get(capturesOf[1] as string);
      if (!item) return send(res, 404, { error: "not found" });
      if (this.capturesBusy > 0) {
        this.capturesBusy--;
        return send(res, 409, { error: "the item is still being processed" });
      }
      const parsed = CreateCapture.safeParse(body);
      if (!parsed.success) return send(res, 400, { error: "invalid request" });
      this.captures.push({ itemId: item.id, body: parsed.data });
      const capture = parsed.data;
      const highlight: Highlight = {
        id: this.id("highlight"),
        itemId: item.id,
        kind: capture.kind,
        quote: capture.kind === "image" ? capture.alt : "",
        prefix: "",
        suffix: "",
        position: null,
        time: null,
        rects: null,
        capture: {
          source: capture.kind === "image" ? capture.source : null,
          mediaType: capture.image?.mediaType ?? null,
          at: null,
          description: null,
          descriptionStatus: "pending",
        },
        createdAt: 0,
        updatedAt: 0,
      };
      this.highlights.push(highlight);
      return send(res, 201, { highlight, note: null });
    }
    if (method === "POST" && path === "/items") {
      if (this.saveMs) await wait(this.saveMs);
      const { url: pageUrl, html } = body as { url: string; html?: string };
      // Like the API (#266): the page saved again is the item it already is.
      const kept = [...this.items.values()].find((item) => item.url === pageUrl);
      if (kept)
        return send(res, 202, {
          id: kept.id,
          type: kept.type,
          status: "ready",
          shelf: kept.shelf,
          keptBefore: true,
        });
      const id = this.id("item");
      const result = html ? await extract({ html, url: pageUrl }) : null;
      const item: StoredItem = {
        id,
        type: result?.type ?? itemTypeForUrl(pageUrl),
        url: pageUrl,
        shelf: "reading",
        html,
        title: result?.title ?? null,
        blocks: result?.blocks ?? [],
        extractor: result?.extractor ?? { name: "none", version: "0" },
      };
      this.items.set(id, item);
      return send(res, 202, {
        id,
        type: itemTypeForUrl(pageUrl),
        status: "queued",
        shelf: item.shelf,
      });
    }
    if (method === "GET" && path === "/changes") {
      if (this.slowMs) await wait(this.slowMs);
      const cursor = Number(url.searchParams.get("cursor") ?? "0");
      const all = [...this.items.values()].map((item, i) => ({
        cursor: i + 1,
        entity: "item",
        id: item.id,
        op: "upsert",
        fields: { url: item.url, type: item.type },
        at: 0,
      }));
      const changes = all.filter((change) => change.cursor > cursor);
      return send(res, 200, { changes, cursor: changes.at(-1)?.cursor ?? cursor, more: false });
    }
    if (method === "GET" && path === "/collections") {
      if (this.collectionsMs) await wait(this.collectionsMs);
      return send(res, 200, {
        // The list says how many items each holds (decision 837).
        collections: this.collections.map((collection) => ({
          ...collection,
          itemCount: [...this.memberships.values()].filter((ids) => ids.includes(collection.id))
            .length,
        })),
        suggested: url.searchParams.has("for") ? this.suggested : [],
      });
    }
    if (method === "POST" && path === "/collections") {
      if (this.refuseCollections) return send(res, 503, { error: "unavailable" });
      const name = String((body as { name: string }).name);
      const existing = this.collections.find((c) => c.name.toLowerCase() === name.toLowerCase());
      return send(res, existing ? 200 : 201, existing ?? this.addCollection(name));
    }
    if (collectionsOf) {
      const itemId = collectionsOf[1] as string;
      if (method === "PUT")
        this.memberships.set(itemId, (body as { collectionIds: string[] }).collectionIds);
      return send(res, 200, { collectionIds: this.memberships.get(itemId) ?? [] });
    }
    if (method === "POST" && path === "/notes") {
      if (this.slowMs) await wait(this.slowMs);
      const {
        targetType,
        targetId,
        body: text,
      } = body as { targetType: "item" | "highlight"; targetId: string; body: string };
      const note: Note = {
        id: this.id("note"),
        itemId:
          targetType === "item"
            ? targetId
            : (this.highlights.find((h) => h.id === targetId)?.itemId ?? ""),
        targetType,
        targetId,
        body: text,
        createdAt: 0,
        updatedAt: 0,
      };
      this.notes.push(note);
      return send(res, 201, note);
    }
    const noteOf = /^\/notes\/([^/]+)$/.exec(path);
    if (method === "PATCH" && noteOf) {
      if (this.slowMs) await wait(this.slowMs);
      const note = this.notes.find((n) => n.id === noteOf[1]);
      if (!note) return send(res, 404, { error: "not found" });
      note.body = (body as { body: string }).body;
      return send(res, 200, note);
    }
    if (contentOf) {
      const item = this.items.get(contentOf[1] as string);
      if (!item) return send(res, 404, { error: "not found" });
      return send(res, 200, {
        itemId: item.id,
        blocks: item.blocks,
        extractor: item.extractor,
        quality: 1,
      });
    }
    if (highlightsOf) {
      const item = this.items.get(highlightsOf[1] as string);
      if (!item) return send(res, 404, { error: "not found" });
      if (method === "GET")
        return send(res, 200, {
          highlights: this.highlights.filter((h) => h.itemId === item.id),
          notes: this.notes.filter((n) => n.itemId === item.id),
        });
      if (this.highlightsBusy > 0) {
        this.highlightsBusy--;
        return send(res, 409, { error: "the item is still being processed" });
      }
      // As in apps/api/src/index.ts.
      const {
        quote,
        prefix = "",
        suffix = "",
        position,
      } = body as {
        quote: string;
        prefix?: string;
        suffix?: string;
        position?: { start: number; end: number };
      };
      const text = contentText(item.blocks);
      const selector = { quote, prefix, suffix, position: position ?? null };
      const found =
        position && text.slice(position.start, position.end) === quote
          ? position
          : (anchor(text, selector) ?? anchorIgnoringWhitespace(text, selector));
      if (!found) return send(res, 422, { error: "quote not found in the item's content" });
      const highlight: Highlight = {
        id: this.id("highlight"),
        itemId: item.id,
        kind: "text",
        ...describe(text, found),
        position: found,
        time: null,
        rects: null,
        capture: null,
        createdAt: 0,
        updatedAt: 0,
      };
      this.highlights.push(highlight);
      return send(res, 201, { highlight, note: null });
    }
    if (itemPath) {
      const item = this.items.get(itemPath[1] as string);
      return item ? send(res, 200, item) : send(res, 404, { error: "not found" });
    }
    send(res, 404, { error: `no route for ${method} ${path}` });
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}
