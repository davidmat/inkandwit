/** Which files of the repository an app's words are found in, and the lists that go with them. */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { type Apart, type Compiled, compile } from "./compile.ts";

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

/** Every message the web app can say, with where it stands. `root` may be another checkout. */
export function findMessages(root = ROOT): Found {
  const found: Found = new Map();
  const add = (text: string, file: string, near: string) =>
    found.set(text, [...(found.get(text) ?? []), { file, near }]);
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (isSource(join(ROOT, relative(root, path)))) {
        const compiled = compileSource(readFileSync(path, "utf8"), path);
        for (const { text, near, line } of compiled?.messages ?? [])
          add(text, `${relative(root, path)}:${line}`, near);
      }
    }
  };
  for (const dir of DIRS) walk(join(root, dir));
  for (const text of HEARD)
    add(text, "apps/api", "a sentence of the API, or a line of the activity log");
  return found;
}
