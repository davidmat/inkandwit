/**
 * The iPhone app's words (decisions 1923 and 1924). Xcode says what the app's texts are, and
 * `apps/apple/words.json` keeps that list; from it and the translations the app's build writes
 * Apple's string catalogues, which no one edits and the repository does not hold.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Node, parse } from "./message.ts";

type Words = Readonly<Record<string, string>>;

/** One text of the app: what the system looks up, and what a translator is given. */
export type AppText = {
  /** The key as the compiler writes it: `%lld items`. */
  key: string;
  /** The message: `{count} items`, or `Archive@place` for one of two meanings. */
  text: string;
  /** Where the source says it. */
  at: string;
  /** The catalogues it is in: `InkAndWit/Localizable`. */
  in: string[];
};

export const WORDS_FILE = "apps/apple/words.json";

export const readAppTexts = (root: string): AppText[] =>
  existsSync(join(root, WORDS_FILE))
    ? (JSON.parse(readFileSync(join(root, WORDS_FILE), "utf8")) as AppText[])
    : [];

/** A value in a key: `%@`, `%lld`, `%2$@`, or the name of the app in a phrase for Siri. */
const VALUE = /%(?:(\d+)\$)?(@|lld|llu|ld|d|lf|f|\.\d+f)|\$\{(\w+)\}/g;
const WHOLE = /^l?l?[du]$/;

/** A text with each of its values as one sign, by which the same sentence is found elsewhere. */
export const shapeOf = (text: string): string =>
  text
    .replace(VALUE, "\0")
    .replace(/\{\w+\}/g, "\0")
    .replaceAll("%%", "%");

/**
 * Where the app and the web app say one English word for two things, and name them differently:
 * the app's key, and the web app's message (`messages/apart.json`).
 */
const MEANT: Readonly<Record<string, string>> = {
  Archive: "Archive@action",
  "Archive (place)": "Archive",
  "Highlight (action)": "Highlight@action",
  Done: "Done@action",
  "Done (ended)": "Done",
};

/**
 * The message a translator is given for a key. A sentence another app says too is that one's
 * message, so it is translated once. `others` holds those, by their shape.
 */
export function messageOf(
  key: string,
  english: string,
  names: readonly string[],
  others: ReadonlyMap<string, string>,
): string {
  const meant = MEANT[key];
  if (meant) return meant;
  if (key !== english) {
    const meaning = / \((\w+)\)$/.exec(key)?.[1];
    if (!meaning) throw new Error(`"${key}" stands for "${english}" and does not name its meaning`);
    return `${english}@${meaning}`;
  }
  const other = others.get(shapeOf(key));
  if (other) return other;
  const taken = new Set<string>();
  let i = 0;
  return key
    .replace(VALUE, (_, __, ___, system) => {
      const name = (system as string | undefined) ?? names[i] ?? "value";
      i++;
      let own = name;
      for (let n = 2; taken.has(own); n++) own = `${name}${n}`;
      taken.add(own);
      return `{${own}}`;
    })
    .replaceAll("%%", "%");
}

type Value = { at: number; as: string; name: string };

/** The values of a key, with the names its message gives them, in the order of the key. */
export function valuesOf(key: string, text: string): Value[] {
  const names = [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name as string);
  return [...key.matchAll(VALUE)].map(([, at, as, system], i) => ({
    at: at ? Number(at) : i + 1,
    as: system ? `$\{${system}}` : (as as string),
    name: names[i] as string,
  }));
}

/** Whether a key is a format, in which a per cent sign is written twice. */
const isFormat = (key: string) => /%(?:\d+\$)?(?:@|l|d|f|\.)|%%/.test(key);

type Unit = { stringUnit: { state: "translated"; value: string } };
type Substitution = {
  argNum: number;
  formatSpecifier: string;
  variations: { plural: Record<string, Unit> };
};
export type Localization = Unit & { substitutions?: Record<string, Substitution> };

const unit = (value: string): Unit => ({ stringUnit: { state: "translated", value } });

/**
 * A translation as Apple's catalogue has it: values by their place, and each choice by a number as
 * a substitution. A choice by a value that is no whole number takes its general form.
 */
export function localization(key: string, text: string, translated: string): Localization {
  const values = valuesOf(key, text);
  const format = isFormat(key);
  const substitutions: Record<string, Substitution> = {};
  const put = (name: string): string => {
    const value = values.find((one) => one.name === name);
    if (!value) throw new Error(`"${key}" has no value {${name}}`);
    if (value.as.startsWith("$")) return value.as;
    return values.length > 1 ? `%${value.at}$${value.as}` : `%${value.as}`;
  };
  const write = (nodes: readonly Node[], on?: string): string =>
    nodes
      .map((node) => {
        if (typeof node === "string") return format ? node.replaceAll("%", "%%") : node;
        if ("value" in node) return node.value === on ? "%arg" : put(node.value);
        if ("tag" in node) throw new Error(`"${key}" has an element in it`);
        const value = values.find(({ name }) => name === node.on);
        if (!value || !WHOLE.test(value.as)) return write(node.cases.other as Node[]);
        let name = node.on;
        while (Object.hasOwn(substitutions, name)) name += "_";
        // Apple knows no "=1" beside the forms of a language.
        const forms = Object.entries(node.cases).filter(([form]) => !form.startsWith("="));
        substitutions[name] = {
          argNum: value.at,
          formatSpecifier: value.as,
          variations: {
            plural: Object.fromEntries(
              forms.map(([form, inside]) => [form, unit(write(inside, node.on))]),
            ),
          },
        };
        return `%#@${name}@`;
      })
      .join("");
  const value = write(parse(translated));
  return { ...unit(value), ...(Object.keys(substitutions).length ? { substitutions } : {}) };
}

/** Which form a number takes, asked by `Heard.swift` of the system: each form says its own name. */
const FORM_KEY = "Plural form %lld";
function formOf(code: string): Localization {
  const forms = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
  const cases = forms.map((form) => `${form} {${form}}`).join(" ");
  return localization(FORM_KEY, "Plural form {n}", `{n, plural, ${cases}}`);
}

/**
 * A sentence of the API's for the app. The app fills its values in by itself, so a choice by a
 * number becomes a sentence for each form, `…@few`, and `…@` names the value it goes by.
 */
export function heardWords(text: string, translated: string): Record<string, string> {
  const nodes = parse(translated);
  let on: string | undefined;
  const forms = new Set<string>();
  for (const node of nodes)
    if (typeof node !== "string" && "on" in node) {
      on ??= node.on;
      for (const form of Object.keys(node.cases)) if (/^[a-z]+$/.test(form)) forms.add(form);
    }
  forms.delete("other");
  const write = (all: readonly Node[], form: string): string =>
    all
      .map((node) => {
        if (typeof node === "string") return node;
        if ("value" in node) return `{${node.value}}`;
        if ("tag" in node) throw new Error(`"${text}" has an element in it`);
        return write(node.cases[form] ?? (node.cases.other as Node[]), form);
      })
      .join("");
  const said = { [text]: write(nodes, "other") };
  if (!on) return said;
  said[`${text}@`] = on;
  for (const form of forms) said[`${text}@${form}`] = write(nodes, form);
  return said;
}

type Entry = { extractionState: "manual"; localizations: Record<string, Localization> };

/** The texts no compiler finds: the menu of the app's icon, named in `Config/Info.plist`. */
const ICON_MENU = ["Add a link", "Search", "Ask the Librarian"];

/** The app's string catalogues, by their path in `apps/apple`. */
export function appCatalogues(
  texts: readonly AppText[],
  heard: readonly string[],
  translations: Readonly<Record<string, Words>>,
): Map<string, string> {
  const tables = new Map<string, Map<string, Entry>>();
  const add = (table: string, key: string, code: string, said: Localization) => {
    const entries = tables.get(table) ?? new Map<string, Entry>();
    tables.set(table, entries);
    const entry = entries.get(key) ?? { extractionState: "manual", localizations: {} };
    entries.set(key, entry);
    entry.localizations[code] = said;
  };
  const menu = ICON_MENU.map((text) => ({ key: text, text, in: ["InkAndWit/InfoPlist"] }));
  for (const { key, text, in: places } of [...texts, ...menu])
    for (const table of places) {
      // English too: a key that tells two meanings apart is not what the app is to say.
      add(table, key, "en", localization(key, text, text.replace(/@[a-z]+$/, "")));
      for (const [code, words] of Object.entries(translations)) {
        const said = Object.hasOwn(words, text) ? words[text] : undefined;
        if (said) add(table, key, code, localization(key, text, said));
      }
    }
  for (const target of ["InkAndWit", "InkAndWitShare"]) {
    add(`${target}/Localizable`, FORM_KEY, "en", formOf("en"));
    for (const [code, words] of Object.entries(translations)) {
      add(`${target}/Localizable`, FORM_KEY, code, formOf(code));
      for (const text of heard) {
        const translated = Object.hasOwn(words, text) ? words[text] : undefined;
        if (!translated) continue;
        for (const [key, said] of Object.entries(heardWords(text, translated)))
          add(`${target}/Heard`, key, code, unit(said));
      }
    }
  }
  const files = new Map<string, string>();
  for (const [table, entries] of tables) {
    const strings = Object.fromEntries(entries);
    files.set(
      `${table}.xcstrings`,
      `${JSON.stringify({ sourceLanguage: "en", strings, version: "1.0" })}\n`,
    );
  }
  return files;
}
