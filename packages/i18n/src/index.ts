/**
 * What an app says its words with. The build puts the calls of `$say` and `$draw` in
 * (`compile.ts`, decision 1915); by hand an app uses only what is below them. The language is
 * chosen once, before any of the app's own code runs (`head.ts`), so a sentence kept in a constant
 * is in it too, and another language is a reload.
 */
import { createElement, Fragment, type ReactNode } from "react";
import { type LanguageCode, languageOf } from "./languages.ts";
import { fill, type Node, parse } from "./message.ts";

export {
  LANGUAGES,
  type Language,
  type LanguageCode,
  languageFor,
  languageOf,
} from "./languages.ts";

type Words = Readonly<Record<string, string>>;

let language: LanguageCode = "en";
let words: Words = {};
let read = new Map<string, Node[]>();
let shapes: [RegExp, string, string[]][] | null = null;

/** Sets the language of the page and its words. */
export function speak(code: LanguageCode, messages: Words) {
  language = code;
  words = messages;
  read = new Map();
  shapes = null;
}

/** The language the page is in. */
export const spoken = (): LanguageCode => language;
export const rightToLeft = (): boolean => languageOf(language)?.rtl === true;

/**
 * The locale for dates and numbers: the reader's own while the page is in their browser's
 * language, so that a British reader keeps their order of a date, and the page's otherwise.
 */
export function locale(): string | undefined {
  if (language === "en") return undefined;
  const own = typeof navigator === "undefined" ? undefined : navigator.language;
  const base = language.split("-")[0] as string;
  const as = own?.toLowerCase().split("-")[0] === base && base !== "zh" ? own : language;
  // Counts are in plural messages, which read the digits 0 to 9.
  return base === "ar" ? `${as}-u-nu-latn` : as;
}

function nodesOf(text: string): { nodes: Node[]; language: string } {
  const translated = Object.hasOwn(words, text) ? (words[text] as string) : null;
  const said = translated ?? text.replace(/@[a-z]+$/, "");
  let nodes = read.get(said);
  if (!nodes) {
    try {
      nodes = parse(said);
    } catch {
      nodes = [said];
    }
    read.set(said, nodes);
  }
  return { nodes, language: translated === null ? "en" : language };
}

/** A value that is itself a sentence of the API's, such as the reason in “Not working: …”. */
function knownOr(value: unknown): unknown {
  if (language === "en" || typeof value !== "string" || !value.includes(" ")) return value;
  // With its full stop, or the title of an item called “Up next” would be taken for the app's.
  if (/[.!?]$/.test(value)) return heard(value);
  return Object.hasOwn(words, `${value}.`) ? $say(`${value}.`).replace(/[.。।]$/, "") : value;
}

type Values = Readonly<Record<string, unknown>>;

/** A sentence in the page's language. */
export function $say(text: string, values: Values = {}): string {
  const { nodes, language: as } = nodesOf(text);
  return fill<string>(nodes, as, values, {
    text: (said) => said,
    value: (value) => String(knownOr(value)),
    tag: (_, inside) => inside?.join("") ?? "",
  }).join("");
}

/** A sentence with elements in it. */
export function $draw(
  text: string,
  values: Values,
  tags: readonly ((inside: ReactNode) => ReactNode)[],
  lead = "",
  tail = "",
): ReactNode {
  const { nodes, language: as } = nodesOf(text);
  const drawn = fill<ReactNode>(nodes, as, values, {
    text: (said) => said,
    value: (value) => knownOr(value) as ReactNode,
    tag: (at, inside) => tags[at - 1]?.(inside && createElement(Fragment, null, ...inside)),
  });
  return createElement(Fragment, null, lead || null, ...drawn, tail || null);
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A day in a sentence of the API's, such as “12 March 2027”, as the language writes it. */
function dayOr(text: string): string {
  const day = /^\d{1,2} [A-Z][a-z]+(?: \d{4})?$/.test(text)
    ? Date.parse(/\d{4}$/.test(text) ? `${text} UTC` : `${text} 2000 UTC`)
    : Number.NaN;
  if (Number.isNaN(day)) return text;
  return new Intl.DateTimeFormat(locale(), {
    day: "numeric",
    month: "long",
    ...(/\d{4}$/.test(text) ? { year: "numeric" } : {}),
    timeZone: "UTC",
  }).format(day);
}

/**
 * A sentence that came whole from elsewhere, as the API's are: looked up as it is, then as one of
 * the messages with values in it. What is not known stays as it came.
 */
export function heard(text: string): string {
  if (language === "en") return text;
  if (Object.hasOwn(words, text)) return $say(text);
  // The one with the most words of its own first, so that “Moved “a” to the Archive” is not
  // taken for a looser one.
  const own = (key: string) => key.replace(/\{\w+\}/g, "").length;
  shapes ??= Object.keys(words)
    .filter((key) => /\{\w+\}/.test(key) && !/<\d/.test(key) && own(key) >= 7)
    .sort((a, b) => own(b) - own(a))
    .map((key) => {
      const names = [...key.matchAll(/\{(\w+)\}/g)].map(([, name]) => name as string);
      return [
        new RegExp(
          `^${key
            .split(/\{\w+\}/)
            .map(escaped)
            .join("(.+?)")}$`,
          "s",
        ),
        key,
        names,
      ] as [RegExp, string, string[]];
    });
  for (const [shape, key, names] of shapes) {
    const found = shape.exec(text);
    if (found)
      return $say(
        key,
        Object.fromEntries(names.map((name, i) => [name, dayOr(found[i + 1] as string)])),
      );
  }
  return text;
}

// The words the script in the page's head fetched, if the page is in another language than English.
const given = (globalThis as { libraryWords?: { code: LanguageCode; words: Words } }).libraryWords;
if (given) {
  speak(given.code, given.words);
  document.documentElement.lang = given.code;
  if (rightToLeft()) document.documentElement.dir = "rtl";
}
