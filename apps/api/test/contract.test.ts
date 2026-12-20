/**
 * The API serves exactly the routes of the contract in packages/schema (decision 204), and answers
 * in the shapes it names. A route added to the API without a contract entry, or a contract entry
 * the API does not serve, fails here.
 */
import { CONTRACT, RETIRED_PATHS } from "@library/schema/contract";
import { openApiDocument } from "@library/schema/openapi";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { app } from "../src/index";
import { call, createUser } from "./helpers";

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
        !o.admin &&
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
      // The admin's own routes, which a member is refused, are the admin's to read.
      if (o.admin || !served) continue;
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
    // The walk does find such a field where there is one: the admin's model prices.
    const admin = document.paths["/admin/ai"]?.get?.responses as Record<
      string,
      { content?: Record<string, { schema?: unknown }> }
    >;
    const prices = new Set<string>();
    for (const body of Object.values(admin ?? {}))
      for (const media of Object.values(body.content ?? {}))
        schemaFields(media.schema, document.components.schemas, prices);
    expect([...prices].filter(namesMoney)).toContain("price");
  });
});
