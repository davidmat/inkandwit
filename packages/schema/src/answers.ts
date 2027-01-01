/**
 * What every answer of the API has held so far, and which changes to it break a reader of another
 * day (decision 1643): a copy of an answer a device kept is read by a later version of the app,
 * and a tab left open reads the answers of a later API. `answers.test.ts` holds `answers.json`
 * (one line for each field) to the contract with this.
 */

import { z } from "zod";
import { CONTRACT } from "./contract";
import * as schemas from "./index";

type Json = Record<string, unknown>;

/** What each place in the answers may hold: `Item.title` is `null | string`. */
export type Shape = Record<string, string>;

/** Marks a field an answer may lack: it is optional, or has a default. */
const MAY_LACK = "may be missing, ";
const OR = " | ";
const ROOT = "#";

const literal = (value: unknown) => (value === null ? "null" : JSON.stringify(value));

/** Every place in the answers of the contract, with what it may hold as the reader asks for it. */
export function answersShape(): Shape {
  const registry = z.registry<{ id: string }>();
  for (const [id, value] of Object.entries(schemas))
    if (value instanceof z.ZodType && /^[A-Z][A-Za-z]+$/.test(id) && !registry.has(value))
      registry.add(value, { id });
  const roots: [string, string][] = [];
  for (const o of CONTRACT) {
    if (!(o.response instanceof z.ZodType)) continue;
    const call = `${o.method.toUpperCase()} ${o.path}`;
    const known = registry.get(o.response)?.id;
    if (!known) registry.add(o.response, { id: call });
    roots.push([call, known ?? call]);
  }
  const { schemas: all } = z.toJSONSchema(registry, {
    io: "input",
    unrepresentable: "any",
    uri: (id) => `${ROOT}${id}`,
  }) as { schemas: Record<string, Json> };

  const shape: Shape = {};
  const seen = new Set<string>();

  /** What the schema at a place may be, writing down the places inside it. */
  const kinds = (schema: Json, place: string): string[] => {
    if (typeof schema.$ref === "string") {
      const ref = schema.$ref;
      if (ref === ROOT || ref.startsWith("#/")) return ["itself"];
      const name = ref.slice(ROOT.length);
      visit(name);
      return [name];
    }
    if ("const" in schema) return [literal(schema.const)];
    if (Array.isArray(schema.enum)) return schema.enum.map(literal);
    const options = (schema.anyOf ?? schema.oneOf) as Json[] | undefined;
    if (options)
      return options.flatMap((option, at) => kinds(option, `${place}${variant(option, at)}`));
    if (Array.isArray(schema.allOf))
      return (schema.allOf as Json[]).flatMap((part) => kinds(part, place));
    if (schema.type === "array") {
      const items = (schema.items ?? {}) as Json;
      hold(`${place}[]`, items);
      return ["list"];
    }
    if (schema.type === "object") {
      shape[place] ??= "object";
      const required = new Set((schema.required ?? []) as string[]);
      for (const [name, field] of Object.entries((schema.properties ?? {}) as Record<string, Json>))
        hold(`${place}.${name}`, field, !required.has(name));
      if (schema.additionalProperties && typeof schema.additionalProperties === "object")
        hold(`${place}{}`, schema.additionalProperties as Json);
      return [`object`];
    }
    return [typeof schema.type === "string" ? schema.type : "anything"];
  };

  const hold = (place: string, schema: Json, mayLack = false) => {
    const held = [...new Set(kinds(schema, place))].sort().join(OR);
    shape[place] = mayLack ? MAY_LACK + held : held;
  };

  const visit = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    const schema = all[name];
    if (schema) hold(name, schema);
  };

  for (const [call, name] of roots) {
    visit(name);
    if (call !== name) shape[call] = name;
  }
  return Object.fromEntries(Object.entries(shape).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Tells the members of a union apart by what each is always: `(type paragraph)`. */
function variant(option: Json, at: number): string {
  if (option.type !== "object") return "";
  for (const [name, field] of Object.entries((option.properties ?? {}) as Record<string, Json>))
    if (typeof field.const === "string") return `(${name} ${field.const})`;
  return `(${at + 1})`;
}

const read = (held: string) => {
  const mayLack = held.startsWith(MAY_LACK);
  return { mayLack, kinds: (mayLack ? held.slice(MAY_LACK.length) : held).split(OR) };
};

/** Whether a value that was of this kind can still be read. */
const stillRead = (kind: string, now: string[]) =>
  now.includes(kind) ||
  now.includes("anything") ||
  (kind === "integer" && now.includes("number")) ||
  (kind.startsWith('"') && now.includes("string"));

/** What a list or a record holds: it is read only where the list itself is there. */
const held = (place: string) => /(\[\]|\{\})$/.test(place);

/** The object a field is in: `Item` for `Item.title`. */
const holder = (place: string) => /^(.*)\.[^.]+$/.exec(place)?.[1];

/**
 * The changes from one shape to the next that a reader of another day cannot take, each in words
 * that begin with the place: a field that is new and always asked for, one that is gone, one that
 * may now be null, and a value that is no longer taken.
 */
export function breaks(before: Shape, now: Shape): { place: string; why: string }[] {
  const found: { place: string; why: string }[] = [];
  const say = (place: string, why: string) => found.push({ place, why });
  for (const [place, holds] of Object.entries(now)) {
    const was = before[place];
    const at = holder(place);
    const { mayLack, kinds } = read(holds);
    if (was === undefined) {
      if (at && before[at] !== undefined && !mayLack && !held(place) && !place.includes(" /"))
        say(place, "is new and has no default, so an answer from before it cannot be read");
      continue;
    }
    const old = read(was);
    if (old.mayLack && !mayLack) say(place, "could be missing, and now has to be there");
    for (const kind of old.kinds)
      if (!stillRead(kind, kinds)) say(place, `could be ${kind}, which is no longer read`);
    if (kinds.includes("null") && !old.kinds.includes("null") && !old.kinds.includes("anything"))
      say(place, "was never null, and an app from before cannot read null there");
  }
  for (const place of Object.keys(before)) {
    const at = holder(place);
    if (now[place] === undefined && at && now[at] !== undefined)
      say(place, "is gone, and an app from before still asks for it");
  }
  return found;
}
