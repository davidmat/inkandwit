/** Which files of the repository an app's words are found in, and the lists that go with them. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { type Apart, type Compiled, compile } from "./compile.ts";
import { pageMessages } from "./page.ts";

export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const MESSAGES = fileURLToPath(new URL("../messages/", import.meta.url));

const list = (name: string) =>
  JSON.parse(readFileSync(join(MESSAGES, `${name}.json`), "utf8")) as string[];

/** Strings that look like words and are none. */
export const NOT_TEXT: ReadonlySet<string> = new Set(list("not-text"));
/** Words that mean another thing in another place. */
export const APART = JSON.parse(readFileSync(join(MESSAGES, "apart.json"), "utf8")) as Apart;
/** What the API says of itself, which the web app passes through `heard`. */
export const HEARD: readonly string[] = list("heard");

const DIRS = ["apps/web/src", "packages/reader/src", "packages/schema/src"];

/**
 * Files whose English is for a program or an assistant, or for a place without the page's language
 * (the service worker).
 */
const LEFT =
  /\.(?:test|gen|d)\.tsx?$|\/sw\.ts$|\/(?:webmcp|testing|report|config|main|wordmark-path|mark-path)\.tsx?$|packages\/schema\/src\/(?!publicist\.ts$)/;

export function isSource(path: string): boolean {
  const from = relative(ROOT, path).split(sep).join("/");
  return DIRS.some((dir) => from.startsWith(`${dir}/`)) && /\.tsx?$/.test(from) && !LEFT.test(from);
}

export const compileSource = (code: string, path: string, from?: string): Compiled =>
  compile(code, path, from, NOT_TEXT, APART);

export type Found = Map<string, { file: string; near: string }[]>;

const add = (found: Found, text: string, file: string, near: string) =>
  found.set(text, [...(found.get(text) ?? []), { file, near }]);

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );

function addCompiled(found: Found, root: string, path: string) {
  const compiled = compileSource(readFileSync(path, "utf8"), path);
  for (const { text, near, line } of compiled?.messages ?? [])
    add(found, text, `${relative(root, path)}:${line}`, near);
}

function addHeard(found: Found) {
  for (const text of HEARD)
    add(found, text, "apps/api", "a sentence of the API, or a line of the activity log");
}

/** Every message the web app can say, with where it stands. `root` may be another checkout. */
export function findMessages(root = ROOT): Found {
  const found: Found = new Map();
  for (const dir of DIRS)
    for (const path of files(join(root, dir)))
      if (isSource(join(ROOT, relative(root, path)))) addCompiled(found, root, path);
  addHeard(found);
  return found;
}

/** What the e-mails say (`apps/api/src/mail.ts`, decision 1921). */
export function findMail(root = ROOT): Found {
  const found: Found = new Map();
  addCompiled(found, root, join(root, "apps/api/src/mail.ts"));
  return found;
}

/** The pages of the site that are in every language; the legal ones are in English alone. */
export const SITE_PAGES = [
  "index",
  "support",
  "404",
  "requested",
  "requests-closed",
  "request-again",
] as const;

/** Where the site keeps the words its deploy's facts stand in, a form for each set of facts. */
const SITE_FORMS = "apps/site/controller-words.json";

/**
 * What the site's pages say (decision 1920), and what its build writes into them of who runs it
 * (decision 1964): a mark in a page ends a sentence, its words are a message of their own in each
 * of their forms, and a fact of the deploy is an element that no language changes (`<1/>`).
 */
export function findSite(root = ROOT): Found {
  const found: Found = new Map();
  for (const text of SITE_WORDS) add(found, text, "apps/site/languages.ts", text);
  for (const page of SITE_PAGES) {
    const file = `apps/site/${page}.html`;
    for (const text of pageMessages(readFileSync(join(root, file), "utf8")))
      if (!found.has(text)) add(found, text, file, text);
  }
  // A checkout from before decision 1964 has no such file. `missing` reads one beside this
  // checkout, whose forms hold the same words.
  if (!existsSync(join(root, SITE_FORMS))) return found;
  const forms = JSON.parse(readFileSync(join(root, SITE_FORMS), "utf8")) as Record<
    string,
    string[]
  >;
  for (const form of Object.values(forms).flat()) {
    let at = 0;
    const text = form.replace(/\{\w+\}/g, () => `<${++at}/>`);
    // A translator sees the form beside it, which names each fact.
    if (!found.has(text)) add(found, text, SITE_FORMS, form);
  }
  return found;
}

/** Words the build of the site puts into its pages. */
export const SITE_WORDS = ["Languages"] as const;

/** What the extension says: its scripts, its connect page, its manifest, and the API through it. */
export function findExtension(root = ROOT): Found {
  const found: Found = new Map();
  const at = join(root, "apps/extension");
  for (const path of files(join(at, "src")))
    if (path.endsWith(".ts")) addCompiled(found, root, path);
  for (const text of pageMessages(readFileSync(join(at, "src/connect.html"), "utf8")))
    if (!found.has(text)) add(found, text, "apps/extension/src/connect.html", text);
  for (const text of manifestMessages(readFileSync(join(at, "manifest.json"), "utf8")))
    if (!found.has(text)) add(found, text, "apps/extension/manifest.json", text);
  addHeard(found);
  return found;
}

/** The manifest's own words: what the extension does, its button and its keys. */
export const manifestMessages = (manifest: string): string[] =>
  [...manifest.matchAll(/"(?:description|default_title)": "([^"]+)"/g)].map(
    ([, text]) => text as string,
  );

/** Everything the apps say. */
export function findAll(root = ROOT): Found {
  const all: Found = new Map();
  for (const found of [findMessages(root), findMail(root), findSite(root), findExtension(root)])
    for (const [text, places] of found) if (!all.has(text)) all.set(text, places);
  return all;
}
