/**
 * Writes the app's Swift from the two sources every client shares: the models from the API's
 * OpenAPI document, which is generated from the contract in packages/schema, and the colours from
 * the design tokens. `pnpm --filter @library/apple generate` rewrites them; a test fails until
 * they are current.
 *
 * The models are the app's own generator's (decision 1103), because an app on a phone is older
 * than the API it calls: a value of an enum it does not know is kept as it is, and a field it does
 * not know is ignored.
 */

type Schema = {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  oneOf?: Schema[];
  items?: Schema;
  properties?: Record<string, Schema>;
  additionalProperties?: Schema | boolean;
  required?: string[];
};
type Document = { components: { schemas: Record<string, Schema> } };

/** What the app reads. What these name comes with them. */
export const ROOTS = [
  "ApiError",
  "AppSession",
  "ConnectorList",
  "EntryContent",
  "EntrySaved",
  "HighlightCreated",
  "Item",
  "ItemEnrichment",
  "ItemHighlights",
  "Me",
  "SaveResponse",
  "SearchResponse",
  "SourceDiscovery",
  "SyncPage",
  "UpNext",
];

/** What only the reader's page reads: it is handed over as JSON, and Swift knows none of it. */
const UNREAD = new Set(["Block"]);

/** Names Swift or SwiftUI already uses for something the app also uses. */
const RENAMED: Record<string, string> = {
  Capture: "HighlightCapture",
  Link: "ItemLink",
  Progress: "ReadingProgress",
  Tag: "ItemTag",
};

const HEADER = (what: string) =>
  `// Generated from ${what}. Do not edit: run \`pnpm --filter @library/apple generate\`.\n\n`;

const RESERVED = new Set(["as", "default", "extension", "in", "is", "operator", "where"]);
const word = (name: string) => (RESERVED.has(name) ? `\`${name}\`` : name);
const camel = (value: string) =>
  value.replace(/[^A-Za-z0-9]+([A-Za-z0-9])/g, (_, next: string) => next.toUpperCase());
const named = (ref: string) => ref.replace("#/components/schemas/", "");
const swiftName = (schema: string) => RENAMED[schema] ?? schema;

/** The Swift type of a value, and the schemas it names. `null` where only JSON as it is will do. */
function typeOf(schema: Schema): { type: string; optional: boolean; names: string[] } | null {
  if (schema.$ref) {
    const name = named(schema.$ref);
    if (UNREAD.has(name)) return null;
    return { type: swiftName(name), optional: false, names: [name] };
  }
  const either = schema.anyOf ?? schema.oneOf;
  if (either) {
    const rest = either.filter((s) => s.type !== "null");
    const inner = rest.length === 1 && rest[0] ? typeOf(rest[0]) : null;
    return inner && { ...inner, optional: inner.optional || rest.length < either.length };
  }
  const types = [schema.type ?? []].flat();
  const optional = types.includes("null");
  const [type] = types.filter((t) => t !== "null");
  if (type === "array") {
    const inner = schema.items ? typeOf(schema.items) : null;
    return inner && { type: `[${inner.type}]`, optional, names: inner.names };
  }
  if (type === "object" && typeof schema.additionalProperties === "object") {
    const value = typeOf(schema.additionalProperties);
    return value && { type: `[String: ${value.type}]`, optional, names: value.names };
  }
  const plain = { string: "String", number: "Double", integer: "Int", boolean: "Bool" }[type ?? ""];
  return plain ? { type: plain, optional, names: [] } : null;
}

function enumeration(name: string, values: string[]): string {
  const cases = values.map(
    (value) => `    static let ${word(camel(value))} = ${name}(rawValue: ${JSON.stringify(value)})`,
  );
  return `nonisolated struct ${name}: RawRepresentable, Codable, Hashable, Sendable {
    let rawValue: String

${cases.join("\n")}

    init(rawValue: String) { self.rawValue = rawValue }
    init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}
`;
}

export function swiftModels(document: Document, roots = ROOTS): string {
  const schemas = { ...document.components.schemas };
  const todo = [...roots];
  const written = new Map<string, string>();
  for (let name = todo.shift(); name; name = todo.shift()) {
    if (written.has(name)) continue;
    const schema = schemas[name];
    if (!schema) throw new Error(`the OpenAPI document has no schema ${name}`);
    if (schema.enum) {
      written.set(name, enumeration(swiftName(name), schema.enum.map(String)));
      continue;
    }
    if (schema.type !== "object" || !schema.properties)
      throw new Error(`${name} is neither an object nor an enum`);
    const fields: string[] = [];
    for (const [key, whole] of Object.entries(schema.properties)) {
      let value = whole;
      if (value.type === "array" && value.items?.properties) {
        // A thing the contract gives no name of its own is named after where it is.
        const inside = `${name}${key.charAt(0).toUpperCase()}${key.slice(1)}`;
        schemas[inside] = value.items;
        value = { type: "array", items: { $ref: inside } };
      }
      // Swift has a meaning of its own for `self`, with no way to write a property of that name.
      const found = key === "self" ? null : typeOf(value);
      if (!found) {
        fields.push(`    // ${key}: not read by the app.`);
        continue;
      }
      todo.push(...found.names);
      const missing = found.optional || !schema.required?.includes(key);
      fields.push(`    var ${word(key)}: ${found.type}${missing ? "?" : ""}`);
    }
    const id = schema.properties.id ? ", Identifiable" : "";
    written.set(
      name,
      `nonisolated struct ${swiftName(name)}: Codable, Hashable, Sendable${id} {\n${fields.join("\n")}\n}\n`,
    );
  }
  const all = [...written].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, swift]) => swift);
  return `${HEADER("packages/api-client/openapi.json")}import Foundation\n\n${all.join("\n")}`;
}

type Tokens = {
  color: { tokens: { name: string; value: { light: string; dark: string } | string }[] };
};

/** "#rrggbb" or "rgba(r, g, b, a)" as the arguments of the app's own colour initialiser. */
function rgba(value: string): string {
  const hex = value.match(/^#([0-9a-f]{6})$/i)?.[1];
  if (hex) return `0x${hex.toUpperCase()}, 1`;
  const parts = value.match(/^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/)?.slice(1);
  if (!parts) throw new Error(`a colour the app cannot draw: ${value}`);
  const code = parts.slice(0, 3).map((part) => Number(part).toString(16).padStart(2, "0"));
  return `0x${code.join("").toUpperCase()}, ${parts[3]}`;
}

export function swiftTokens(tokens: Tokens): string {
  const lines = tokens.color.tokens.map(({ name, value }) => {
    const { light, dark } = typeof value === "string" ? { light: value, dark: value } : value;
    return `    static let ${camel(name)} = InkColor(light: (${rgba(light)}), dark: (${rgba(dark)}))`;
  });
  return `${HEADER("docs/design/riso-tokens.json")}import SwiftUI\n\nnonisolated enum Ink {\n${lines.join("\n")}\n}\n`;
}
