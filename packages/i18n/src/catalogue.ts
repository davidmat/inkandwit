/**
 * The translations: `messages/<language>.json`, from the English message to the translated one.
 * What a catalogue does not have is shown in English, so a pull request that adds a sentence needs
 * no translation of its own; `node src/cli.ts missing` says what is still to do.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LANGUAGES } from "./languages.ts";
import { type Node, parse } from "./message.ts";
import { findMail, MESSAGES } from "./sources.ts";

export type Catalogue = Record<string, string>;

const fileOf = (code: string) => join(MESSAGES, `${code}.json`);

export const readCatalogue = (code: string): Catalogue =>
  existsSync(fileOf(code)) ? (JSON.parse(readFileSync(fileOf(code), "utf8")) as Catalogue) : {};

export function writeCatalogue(code: string, words: Catalogue) {
  const sorted = Object.fromEntries(
    Object.entries(words).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  writeFileSync(fileOf(code), `${JSON.stringify(sorted, null, 2)}\n`);
}

/**
 * The e-mails' words for the API (`apps/api/src/mail-words.gen.ts`): each language's as one string,
 * which a Worker reads only when it sends a message in it.
 */
export function mailWords(): string {
  const said = [...findMail().keys()];
  const entries = LANGUAGES.flatMap(({ code }) => {
    const all = readCatalogue(code);
    const words = said.flatMap((text) => (Object.hasOwn(all, text) ? [[text, all[text]]] : []));
    return words.length
      ? [`  ${JSON.stringify(code)}: ${JSON.stringify(JSON.stringify(Object.fromEntries(words)))},`]
      : [];
  });
  return [
    "// Written by `node src/cli.ts mail` in packages/i18n. Do not edit.",
    "export const MAIL_WORDS: Readonly<Record<string, string>> = {",
    ...entries,
    "};",
    "",
  ].join("\n");
}

/** The values and elements a message names, and the plural forms it gives. */
function named(
  nodes: readonly Node[],
  into = {
    values: new Set<string>(),
    tags: new Set<number>(),
    plurals: new Map<string, string[]>(),
  },
) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if ("value" in node) into.values.add(node.value);
    else if ("tag" in node) {
      into.tags.add(node.tag);
      if (node.inside) named(node.inside, into);
    } else {
      into.values.add(node.on);
      if (node.kind === "plural") into.plurals.set(node.on, Object.keys(node.cases));
      for (const inside of Object.values(node.cases)) named(inside, into);
    }
  }
  return into;
}

/** What is wrong with a translation, or null: a value lost or made up, a form its language lacks. */
export function faultOf(english: string, translated: string, language: string): string | null {
  if (!translated.trim()) return "is empty";
  const plain = english.replace(/@[a-z]+$/, "");
  let ours: ReturnType<typeof named>;
  try {
    ours = named(parse(translated));
  } catch (error) {
    return (error as Error).message;
  }
  const theirs = named(parse(plain));
  for (const value of theirs.values) if (!ours.values.has(value)) return `loses {${value}}`;
  for (const value of ours.values) if (!theirs.values.has(value)) return `makes up {${value}}`;
  for (const tag of theirs.tags) if (!ours.tags.has(tag)) return `loses <${tag}>`;
  for (const tag of ours.tags) if (!theirs.tags.has(tag)) return `makes up <${tag}>`;
  const forms = new Intl.PluralRules(language).resolvedOptions().pluralCategories as string[];
  for (const [value, given] of ours.plurals) {
    const unknown = given.find(
      (form) => !form.startsWith("=") && form !== "other" && !forms.includes(form),
    );
    if (unknown) return `has a form "${unknown}" of {${value}} that ${language} does not know`;
    const lost = forms.find(
      (form) =>
        form !== "other" &&
        !given.includes(form) &&
        !(form === "many" && ["es", "fr", "it", "pt-BR"].includes(language)),
    );
    if (lost && !(lost === "one" && given.includes("=1")))
      return `has no form "${lost}" of {${value}}`;
  }
  if (/Ink & Wit/.test(plain) && !/Ink & Wit/.test(translated)) return "loses the name Ink & Wit";
  return null;
}
