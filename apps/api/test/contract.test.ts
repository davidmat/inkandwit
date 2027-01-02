/**
 * The API serves exactly the routes of the contract in packages/schema (decision 204), and answers
 * in the shapes it names. A route added to the API without a contract entry, or a contract entry
 * the API does not serve, fails here.
 */
import { AiSettings } from "@library/schema";
import { CONTRACT, RETIRED_PATHS } from "@library/schema/contract";
import { openApiDocument } from "@library/schema/openapi";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { app } from "../src/index";
import { useLinkWeb } from "../src/link-check";
import { newVapidKey } from "../src/web-push";
import { answersPlainly } from "./agent";
import { BODIES, QUERIES } from "./bodies";
import { call, createUser, passkeyChecked, queued, settleBackground, testEnv } from "./helpers";
import { seed } from "./isolation-seed";
import { pathFor } from "./owned";

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

/** Every route the API Worker serves, as `METHOD /path/{param}`. */
function servedRoutes(): string[] {
  const routes = new Set<string>();
  for (const route of app.routes) {
    if (!METHODS.has(route.method) || route.path.includes("*")) continue;
    if (RETIRED_PATHS.includes(route.path)) continue;
    routes.add(`${route.method} ${route.path.replace(/:(\w+)/g, "{$1}")}`);
  }
  return [...routes].sort();
}

/**
 * Words of money and of fair use's settings (decision 840). A member is answered none of them:
 * what the Librarian may use is the admin's to set and to see, in the portal.
 */
const MONEY = new Set([
  "allowance",
  "budget",
  "ceiling",
  "cost",
  "costs",
  "eur",
  "euro",
  "euros",
  "percent",
  "price",
  "prices",
  "spend",
  "spent",
  "usd",
]);
/** Whether a field's name holds one of those words: `costEur`, `monthly_budget`, `spentEur`. */
const namesMoney = (field: string) =>
  field
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((word) => MONEY.has(word));

/** The names of every field in a value, however deep. */
function fieldsOf(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const one of value) fieldsOf(one, found);
  else if (value && typeof value === "object")
    for (const [name, one] of Object.entries(value)) {
      found.add(name);
      fieldsOf(one, found);
    }
  return found;
}

type Schema = { $ref?: string; properties?: Record<string, Schema>; [key: string]: unknown };

/** The fields a schema of the OpenAPI document can carry, following its references. */
function schemaFields(
  schema: unknown,
  components: Record<string, Schema>,
  found = new Set<string>(),
  seen = new Set<string>(),
): Set<string> {
  if (Array.isArray(schema)) {
    for (const one of schema) schemaFields(one, components, found, seen);
    return found;
  }
  if (!schema || typeof schema !== "object") return found;
  const node = schema as Schema;
  if (node.$ref) {
    const name = node.$ref.split("/").at(-1) ?? "";
    if (!seen.has(name)) {
      seen.add(name);
      schemaFields(components[name], components, found, seen);
    }
    return found;
  }
  for (const [name, one] of Object.entries(node.properties ?? {})) {
    found.add(name);
    schemaFields(one, components, found, seen);
  }
  for (const key of ["items", "additionalProperties", "anyOf", "oneOf", "allOf", "prefixItems"])
    schemaFields(node[key], components, found, seen);
  return found;
}

describe("the API contract", () => {
  it("names every route the API serves, and the API serves every route it names", () => {
    const named = CONTRACT.map((o) => `${o.method.toUpperCase()} ${o.path}`).sort();
    expect(new Set(named).size, "each route is named once").toBe(named.length);
    expect(servedRoutes()).toEqual(named);
  });

  it("is served as the OpenAPI document", async () => {
    const response = await call("/openapi.json");
    expect(response.status).toBe(200);
    const document = (await response.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(document).toEqual(openApiDocument());
    expect(document.openapi).toBe("3.1.0");
    expect(Object.keys(document.paths).length).toBe(new Set(CONTRACT.map((o) => o.path)).size);
  });

  it("answers the routes without parameters in the shapes it names", async () => {
    const { cookie } = await createUser();
    const plain = CONTRACT.filter(
      (o) =>
        o.method === "get" &&
        !o.path.includes("{") &&
        (!o.query || o.query.safeParse({}).success) &&
        o.auth !== false &&
        o.response !== null &&
        typeof o.response === "object",
    );
    expect(plain.length).toBeGreaterThan(15);
    for (const o of plain) {
      const response = await call(o.path, { cookie });
      expect(response.status, o.path).toBe(o.status ?? 200);
      const answer = await response.json();
      const parsed = (o.response as z.ZodType).safeParse(answer);
      expect(parsed.success, `${o.path}: ${JSON.stringify(parsed.error?.issues)}`).toBe(true);
      // What is really answered, which a schema that drops unknown fields would not show.
      expect([...fieldsOf(answer)].filter(namesMoney), o.path).toEqual([]);
    }
  });

  /**
   * What the library below cannot be asked for, and why: its answer is a refusal there. The
   * tests of each route read its answer themselves.
   */
  const NOT_ASKED: Record<string, string> = {
    getLayout: "its item is a page, not a PDF",
    upload: "takes a file",
    importSources: "takes a file",
    savePlace: "its item's text holds no long recording",
    createCapture: "its picture is on another site, which no test asks",
    subscribe: "names a kind of source there is not",
    restoreItem: "its item is not in Deleted",
    restoreCollection: "its Collection was not removed",
    actOnCard: "its card offers nothing to do",
    saveChatAnswer: "its answer cites nothing",
    declineAcquisition: "it was accepted a moment before",
    changeEmail: "the address is hers already",
    addPasskey: "takes what a browser signed",
    requestDraft: "its pitch has no checks",
    leaveMembership: "takes the member's own name",
    removeGoogle: "no Google account opens it",
    disconnectAssistant: "it was ended with the passkey removed before",
    disconnectExtension: "its session ended with the passkey removed before",
  };

  // The web app's types and the iPhone app's models are made from these schemas, and an installed
  // app is older than the API: an answer that lost a field would be found on a phone (#804).
  it("answers every route in the shape it names, for a library that holds something", async () => {
    useLinkWeb(async () => new Response("not found", { status: 404 }));
    try {
      const environment = { ...testEnv, VAPID_KEY: await newVapidKey() };
      const member = await createUser("Holds one of everything");
      await passkeyChecked(member.id);
      const library = await seed(member);
      const wrong: string[] = [];
      const refused: string[] = [];
      // Reads first, then changes, and what takes a thing away last: each finds what it needs. The
      // agent's highlight goes before the change that marks its item "do not process".
      const order = (o: (typeof CONTRACT)[number]) => {
        if (o.method === "get" || o.id === "webmcpHighlight") return 0;
        return o.method === "delete" || o.id === "leaveMembership" ? 2 : 1;
      };
      const asked = CONTRACT.filter(
        (o) => o.auth !== false && o.response !== null && typeof o.response === "object",
      ).sort((a, b) => order(a) - order(b));
      for (const o of asked) {
        const sent = BODIES[o.id]?.(library);
        // A question whose run fails is a 502, so the model has an answer to give.
        if (o.id === "webmcpAsk") answersPlainly();
        const response = await call(
          `${pathFor(o, library)}${QUERIES[o.id]?.(library) ?? ""}`,
          {
            method: o.method.toUpperCase(),
            cookie: member.cookie,
            redirect: "manual",
            ...(sent && sent.body !== null ? { body: JSON.stringify(sent.body) } : {}),
          },
          environment,
        );
        if (!response.ok || !response.headers.get("Content-Type")?.includes("application/json")) {
          refused.push(
            `${o.id}: ${response.status} ${(await response.clone().text()).slice(0, 90)}`,
          );
          await response.body?.cancel();
          continue;
        }
        const answer = await response.json();
        const parsed = (o.response as z.ZodType).safeParse(answer);
        if (!parsed.success)
          wrong.push(`${o.id}: ${JSON.stringify(parsed.error.issues).slice(0, 300)}`);
        const money = [...fieldsOf(answer)].filter(namesMoney);
        if (money.length) wrong.push(`${o.id} names ${money.join(", ")}`);
      }
      await settleBackground();
      queued.length = 0;
      expect(wrong).toEqual([]);
      const ids = refused.map((line) => line.split(":")[0]).sort();
      expect(ids, refused.join("\n")).toEqual(Object.keys(NOT_ASKED).sort());
    } finally {
      useLinkWeb(null);
    }
  });

  it("answers a member no amount, no share and no setting of fair use (criterion 13)", () => {
    expect(["costEur", "monthly_budget_micro_eur", "spentEur", "price"].every(namesMoney)).toBe(
      true,
    );
    // Words that only look alike: a site's address is no euro.
    expect(["siteUrl", "pricelessNote", "spending"].some(namesMoney)).toBe(false);
    const document = openApiDocument() as unknown as {
      paths: Record<
        string,
        Record<string, { responses: unknown; requestBody?: unknown; parameters?: unknown }>
      >;
      components: { schemas: Record<string, Schema> };
    };
    const carrying: string[] = [];
    let members = 0;
    for (const o of CONTRACT) {
      const served = document.paths[o.path]?.[o.method];
      expect(served, `${o.method} ${o.path}`).toBeDefined();
      // Every route is a member's: the admin's are not here, they are the portal's (decision 871).
      if (!served) continue;
      members++;
      const fields = schemaFields(
        [served.responses, served.requestBody],
        document.components.schemas,
      );
      // An answer's schema sits under `content`, a level the walk above does not know.
      for (const part of [served.responses, served.requestBody])
        for (const body of Object.values((part ?? {}) as Record<string, unknown>)) {
          const content = (body as { content?: Record<string, { schema?: unknown }> })?.content;
          for (const media of Object.values(content ?? {}))
            schemaFields(media.schema, document.components.schemas, fields);
        }
      const named = [...fields].filter(namesMoney);
      if (named.length) carrying.push(`${o.method.toUpperCase()} ${o.path}: ${named.join(", ")}`);
    }
    expect(members).toBeGreaterThan(100);
    expect(carrying).toEqual([]);
    // The walk does find such a field where there is one: the model prices the portal is
    // answered, in a shape no route of this contract carries.
    const prices = schemaFields(z.toJSONSchema(AiSettings, { io: "output" }), {});
    expect([...prices].filter(namesMoney)).toContain("price");
  });
});
