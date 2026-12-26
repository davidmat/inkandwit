/**
 * Arguments for a tool of the Librarian's or the Publicist's, built from the tool's own argument
 * schema, so that a tool added later is tried without a line in a test.
 */

/** Words of Alice's article, which a search of her library would find. */
export const HER_WORDS = "private article keeping things paragraph";

export interface Schema {
  type?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  minimum?: number;
}

/** A value for one argument: `id` wherever text can name a thing, `pick` choosing among options. */
export function valueFor(schema: Schema, name: string, id: string, pick: number): unknown {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum?.length) return schema.enum[pick % schema.enum.length];
  if (schema.anyOf?.length)
    return valueFor(schema.anyOf[pick % schema.anyOf.length] as Schema, name, id, pick);
  switch (schema.type) {
    case "object":
      return Object.fromEntries(
        Object.entries(schema.properties ?? {}).map(([key, value]) => [
          key,
          valueFor(value, key, id, pick),
        ]),
      );
    case "array":
      return [valueFor(schema.items ?? {}, name, id, pick)];
    case "integer":
    case "number":
      return schema.minimum ?? 1;
    case "boolean":
      return true;
    default:
      return /query|question|words/i.test(name) ? HER_WORDS : id;
  }
}

/** How many options the widest choice among a tool's arguments has. */
export function choices(schema: Schema): number {
  const own = schema.enum?.length ?? schema.anyOf?.length ?? 1;
  const inner = [
    ...Object.values(schema.properties ?? {}),
    ...(schema.items ? [schema.items] : []),
    ...(schema.anyOf ?? []),
  ].map(choices);
  return Math.max(own, ...inner);
}
