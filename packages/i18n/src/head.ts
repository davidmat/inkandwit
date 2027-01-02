/**
 * The script in the page's head (decision 1916): chooses the page's language and has its words
 * fetched before the app's own code runs, which a script written into the page does and no other
 * kind can. In English it does nothing. The build puts it in (`vite.ts`), with where each
 * language's words are.
 */
import { languageFor } from "./languages.ts";
import { chosenLanguage } from "./start.ts";

declare const WORDS_AT: Readonly<Record<string, string>>;

const words =
  WORDS_AT[chosenLanguage() ?? languageFor(navigator.languages ?? [navigator.language])];
if (words) document.write(`<script src="${words}"></script>`);
