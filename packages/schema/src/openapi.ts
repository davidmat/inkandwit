/**
 * The OpenAPI document, generated from the contract (decision 204). Every schema this package
 * exports becomes a named component; answers refer to them, and request bodies and parameters are
 * written inline in their input form (defaults optional). The API serves the document at
 * `/openapi.json`, and `packages/api-client` is generated from it.
 */
import { z } from "zod";
import { CONTRACT, type Operation } from "./contract";
import * as schemas from "./index";

type Json = Record<string, unknown>;

/** Every exported schema, by its export name. */
function namedSchemas(): Map<z.ZodType, string> {
  const names = new Map<z.ZodType, string>();
  for (const [name, value] of Object.entries(schemas))
    if (value instanceof z.ZodType && /^[A-Z][A-Za-z]+$/.test(name) && !names.has(value))
      names.set(value, name);
  return names;
}

/** Drops the `$schema` keys zod writes at the top of each schema. */
function clean(schema: Json): Json {
  const { $schema: _, ...rest } = schema;
  return rest;
}

function inline(schema: z.ZodType, io: "input" | "output"): Json {
  return clean(z.toJSONSchema(schema, { io, unrepresentable: "any" }) as Json);
}

const ERROR = {
  description: "The request failed; `error` says why.",
  content: { "application/json": { schema: { $ref: "#/components/schemas/ApiError" } } },
};

function operation(o: Operation, names: Map<z.ZodType, string>): Json {
  const parameters: Json[] = [];
  for (const name of o.path.match(/\{(\w+)\}/g) ?? [])
    parameters.push({
      name: name.slice(1, -1),
      in: "path",
      required: true,
      schema: { type: "string" },
    });
  if (o.query)
    for (const [name, schema] of Object.entries(o.query.shape)) {
      const field = schema as z.ZodType;
      parameters.push({
        name,
        in: "query",
        required: !field.safeParse(undefined).success,
        schema: inline(field, "input"),
      });
    }

  const status = String(o.status ?? (o.response === null ? 204 : 200));
  let success: Json;
  if (o.response === null) success = { description: "Done." };
  else if (o.response === "binary")
    success = {
      description: "The file.",
      content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
    };
  else if (o.response === "redirect") success = { description: "Redirects onward." };
  else if (o.response === "events")
    success = {
      description: "Server-sent events; each `data:` line is one JSON value.",
      content: { "text/event-stream": { schema: { type: "string" } } },
    };
  else {
    const name = names.get(o.response);
    success = {
      description: "OK.",
      content: {
        "application/json": {
          schema: name ? { $ref: `#/components/schemas/${name}` } : inline(o.response, "output"),
        },
      },
    };
  }

  const body = o.body
    ? "file" in o.body
      ? {
          required: true,
          content: Object.fromEntries(
            (o.body as { file: string[] }).file.map((type) => [
              type,
              { schema: { type: "string", format: "binary" } },
            ]),
          ),
        }
      : {
          required: true,
          content: { "application/json": { schema: inline(o.body as z.ZodType, "input") } },
        }
    : undefined;

  return {
    operationId: o.id,
    summary: o.summary,
    ...(o.admin ? { tags: ["admin"] } : {}),
    security: o.auth === false ? [] : [{ session: [] }],
    ...(parameters.length ? { parameters } : {}),
    ...(body ? { requestBody: body } : {}),
    responses: { [status]: success, default: ERROR },
  };
}

/** The OpenAPI 3.1 document of the whole API. */
export function openApiDocument(): Json {
  const names = namedSchemas();
  const registry = z.registry<{ id: string }>();
  for (const [schema, id] of names) registry.add(schema, { id });
  const { schemas: components } = z.toJSONSchema(registry, {
    io: "output",
    unrepresentable: "any",
    uri: (id) => `#/components/schemas/${id}`,
  }) as { schemas: Record<string, Json> };

  const paths: Record<string, Json> = {};
  for (const o of CONTRACT) paths[o.path] = { ...paths[o.path], [o.method]: operation(o, names) };

  return {
    openapi: "3.1.0",
    info: {
      title: "Library API",
      version: "1",
      description:
        "The API every Library front end is built on (decision 204). Generated from packages/schema; do not edit.",
    },
    components: {
      securitySchemes: { session: { type: "apiKey", in: "cookie", name: "__Host-session" } },
      schemas: Object.fromEntries(
        Object.entries(components)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([id, schema]) => {
            const { $id: _, ...rest } = clean(schema);
            return [id, rest];
          }),
      ),
    },
    paths,
  };
}
