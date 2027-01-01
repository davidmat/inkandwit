/**
 * The translations by hand or by a model (docs/translations.md):
 *
 *   node src/cli.ts missing <language|all> [root ...]  what has no translation yet, as JSON with its place
 *   node src/cli.ts add <language> <file.json> [list]  checks translations and adds them; with the
 *                                                      list `missing` printed, a key is a place in it
 *   node src/cli.ts check                              faults, and how much each language has
 *   node src/cli.ts mail                               writes the e-mails' words for the API
 *   node src/cli.ts prune                              takes out what the apps no longer say
 *
 * A `root` is another checkout, so that what an open pull request says can be translated ahead.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { faultOf, mailWords, readCatalogue, writeCatalogue } from "./catalogue.ts";
import { LANGUAGES } from "./languages.ts";
import { type Found, findAll, ROOT } from "./sources.ts";

const [command, ...args] = process.argv.slice(2);

const foundIn = (roots: string[]): Found => {
  const all = findAll();
  for (const root of roots)
    for (const [text, places] of findAll(root)) if (!all.has(text)) all.set(text, places);
  return all;
};

if (command === "missing") {
  const [language = "all", ...roots] = args;
  const have = language === "all" ? {} : readCatalogue(language);
  const missing = [...foundIn(roots)]
    .filter(([text]) => !Object.hasOwn(have, text))
    .map(([text, places]) => ({ text, at: places[0]?.file, near: places[0]?.near }));
  console.log(JSON.stringify(missing, null, 1));
} else if (command === "add") {
  const [language, file, list] = args as [string, string, string?];
  const numbered = list ? (JSON.parse(readFileSync(list, "utf8")) as { text: string }[]) : [];
  const given = Object.fromEntries(
    Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, string>).map(
      ([key, translated]) => [(list && numbered[Number(key)]?.text) || key, translated],
    ),
  );
  const words = readCatalogue(language);
  let wrong = 0;
  for (const [text, translated] of Object.entries(given)) {
    const fault = faultOf(text, translated, language);
    if (fault) {
      wrong++;
      console.log(`${JSON.stringify(text)}: ${fault}`);
    } else words[text] = translated;
  }
  writeCatalogue(language, words);
  console.log(`${language}: ${Object.keys(given).length - wrong} added, ${wrong} refused`);
  if (wrong) process.exitCode = 1;
} else if (command === "check") {
  const all = findAll();
  for (const { code } of LANGUAGES) {
    const words = readCatalogue(code);
    const faults = Object.entries(words).flatMap(([text, translated]) => {
      const fault = faultOf(text, translated, code);
      return fault ? [`  ${JSON.stringify(text)}: ${fault}`] : [];
    });
    const missing = [...all.keys()].filter((text) => !Object.hasOwn(words, text)).length;
    console.log(`${code}: ${all.size - missing} of ${all.size}, ${faults.length} faults`);
    for (const fault of faults) console.log(fault);
    if (faults.length) process.exitCode = 1;
  }
} else if (command === "mail") {
  writeFileSync(join(ROOT, "apps/api/src/mail-words.gen.ts"), mailWords());
} else if (command === "prune") {
  const all = findAll();
  for (const { code } of LANGUAGES) {
    const words = readCatalogue(code);
    writeCatalogue(
      code,
      Object.fromEntries(Object.entries(words).filter(([text]) => all.has(text))),
    );
  }
} else {
  console.error("missing, add, check, mail or prune");
  process.exitCode = 1;
}
