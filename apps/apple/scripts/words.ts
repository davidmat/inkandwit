/**
 * The list of the app's texts, `words.json`, from which they are translated (decision 1924). Only
 * the compiler knows what a text's key is, so this needs a Mac with Xcode: the workflow "iPhone app"
 * runs it for the label `words`, and so can you.
 *
 *   node scripts/words.ts [en.xliff]
 *
 * With a file it reads one that Xcode wrote before, which any computer can.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { type AppText, messageOf, shapeOf } from "@library/i18n/apple";
import { findOthers, ROOT } from "@library/i18n/sources";

const APP = fileURLToPath(new URL("..", import.meta.url));
const TARGETS = ["InkAndWit", "InkAndWitShare", "InkAndWitWidgets"];

function exported(): string {
  const into = mkdtempSync(join(tmpdir(), "words-"));
  execFileSync(
    "xcodebuild",
    [
      ...["-exportLocalizations", "-project", "InkAndWit.xcodeproj"],
      ...["-localizationPath", into, "-exportLanguage", "en"],
      ...["SWIFT_EMIT_LOC_STRINGS=YES", "CODE_SIGNING_ALLOWED=YES", "CODE_SIGN_IDENTITY=-"],
    ],
    { cwd: APP, stdio: ["ignore", "inherit", "inherit"] },
  );
  return join(into, "en.xcloc", "Localized Contents", "en.xliff");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (xml: string) =>
  xml.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (whole, hex, decimal, name) =>
    hex || decimal
      ? String.fromCodePoint(Number.parseInt(hex ?? decimal, hex ? 16 : 10))
      : (ENTITIES[name as string] ?? whole),
  );

/**
 * What a file of Xcode's says: each catalogue's keys, with the English of each. It puts the texts of
 * every target together, so which of them says one is asked of the source.
 */
function read(xliff: string): { table: string; key: string; english: string }[] {
  return [...xliff.matchAll(/<file original="([^"]+)"[^>]*>([\s\S]*?)<\/file>/g)].flatMap(
    ([, file, inside]) => {
      const table = /([^/]+)\.\w+$/.exec(file as string)?.[1] ?? "";
      // The names in the property lists are the product's own.
      if (table !== "Localizable" && table !== "AppShortcuts") return [];
      const units = (inside as string).matchAll(
        /<trans-unit id="([^"]*)"[^>]*>\s*<source[^>]*>([\s\S]*?)<\/source>/g,
      );
      return [...units].map(([, key, english]) => ({
        table,
        key: plain(key as string),
        english: plain(english as string),
      }));
    },
  );
}

/** Which targets are made of a directory's sources. */
const MADE_OF: Record<string, readonly string[]> = {
  InkAndWit: ["InkAndWit"],
  InkAndWitShare: ["InkAndWitShare"],
  InkAndWitWidgets: ["InkAndWitWidgets"],
  Glance: ["InkAndWit", "InkAndWitWidgets"],
  Shared: TARGETS,
};

const files = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(directory, entry.name))
      : entry.name.endsWith(".swift")
        ? [join(directory, entry.name)]
        : [],
  );

/** The last name in a value does not always say what it is. A translator reads these instead. */
const NAMED: Record<string, string> = {
  actors: "count",
  fresh: "count",
  body: "text",
  formatTime: "time",
  fractionLength: "percent",
  makes: "feed",
  memoryDay: "day",
  of: "when",
  output: "account",
  plural: "kinds",
  prefix: "title",
  separator: "names",
  shelves: "place",
  short: "version",
  trimmed: "words",
  withoutMarks: "count",
};

type Sentence = { at: string; names: string[]; targets: Set<string> };

/** The sentences of the source, by their shape: where each is, and the names of what differs. */
function sentences(): Map<string, Sentence> {
  const found = new Map<string, Sentence>();
  for (const [directory, targets] of Object.entries(MADE_OF))
    for (const path of files(join(APP, directory))) {
      const source = readFileSync(path, "utf8");
      for (let at = source.indexOf('"'); at >= 0; at = source.indexOf('"', at + 1)) {
        const names: string[] = [];
        let shape = "";
        let i = at + 1;
        for (; i < source.length && source[i] !== '"' && source[i] !== "\n"; i++) {
          if (source[i] !== "\\") {
            shape += source[i];
            continue;
          }
          i++;
          if (source[i] !== "(") {
            const code = /^u\{([0-9A-Fa-f]+)\}/.exec(source.slice(i, i + 12));
            shape += code
              ? String.fromCodePoint(Number.parseInt(code[1] as string, 16))
              : source[i] === "n"
                ? "\n"
                : source[i];
            if (code) i += code[0].length - 1;
            continue;
          }
          const from = i + 1;
          for (let open = 1; open && ++i < source.length; )
            open += source[i] === "(" ? 1 : source[i] === ")" ? -1 : 0;
          const said = source.slice(from, i);
          // The last name in it that says something: `items.count` is a count, `app.host` a host.
          const words = [...said.matchAll(/[A-Za-z]\w*/g)].map(([word]) => word);
          const name = words.at(-1) ?? "value";
          names.push(said.includes("ThisDevice") ? "device" : (NAMED[name] ?? name));
          shape += "\0";
        }
        if (!shape) continue;
        const known = found.get(shape);
        if (known) for (const target of targets) known.targets.add(target);
        else
          found.set(shape, {
            at: `apps/apple/${relative(APP, path)}:${source.slice(0, at).split("\n").length}`,
            names,
            targets: new Set(targets),
          });
      }
    }
  return found;
}

const given = process.argv[2];
const source = sentences();
const others = findOthers(ROOT);
const texts = new Map<string, AppText>();
for (const { table, key, english } of read(readFileSync(given ?? exported(), "utf8"))) {
  // A text with no letter in it is the same in every language: "%@ · %@".
  if (!/\p{L}/u.test(shapeOf(key))) continue;
  const place = source.get(shapeOf(english)) ?? source.get(shapeOf(key));
  if (!place) console.warn(`Not found in the source: ${key}`);
  const targets = table === "AppShortcuts" ? ["InkAndWit"] : (place?.targets ?? TARGETS);
  const known = texts.get(key);
  texts.set(key, {
    key,
    text: messageOf(key, english, place?.names ?? [], others),
    at: place?.at ?? "apps/apple",
    in: [...(known?.in ?? []), ...[...targets].map((target) => `${target}/${table}`)],
  });
}
const sorted = [...texts.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
writeFileSync(join(APP, "words.json"), `${JSON.stringify(sorted, null, 2)}\n`);
console.log(`${sorted.length} texts`);
