/**
 * What an app says its words with. The build puts the calls of `$say` and `$draw` in
 * (`compile.ts`, decision 1915); by hand an app uses only what is below them. The language is
 * chosen once, before any of the app's own code runs (`head.ts`), so a sentence kept in a constant
 * is in it too, and another language is a reload.
 */
import { createElement, Fragment, type ReactNode } from "react";
import type { LanguageCode } from "./languages.ts";
import { fill } from "./message.ts";
import { knownOr, nodesOf, rightToLeft, speak, type Words } from "./say.ts";

export {
  LANGUAGES,
  type Language,
  type LanguageCode,
  languageFor,
  languageOf,
  sitePath,
} from "./languages.ts";
export { $say, heard, locale, rightToLeft, speak, spoken } from "./say.ts";

/** A sentence with elements in it. */
export function $draw(
  text: string,
  values: Readonly<Record<string, unknown>>,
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

// The words the script in the page's head fetched, if the page is in another language than English.
const given = (globalThis as { libraryWords?: { code: LanguageCode; words: Words } }).libraryWords;
if (given) {
  speak(given.code, given.words);
  document.documentElement.lang = given.code;
  if (rightToLeft()) document.documentElement.dir = "rtl";
}
