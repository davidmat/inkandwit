/**
 * The web app's stylesheet as the tests read it: `riso.css` with the file of every area it imports
 * in its place, in the order the cascade has them, and without comments.
 */
import { readFileSync } from "node:fs";

const SRC = new URL("../src/", import.meta.url);

/** The files of the areas, in their order. */
export const styleFiles = () =>
  [
    ...readFileSync(new URL("riso.css", SRC), "utf8").matchAll(/@import "(\.\/styles\/[^"]+)";/g),
  ].map(([, file]) => file as string);

const plain = (file: string) =>
  readFileSync(new URL(file, SRC), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

export const stylesheet = () => styleFiles().map(plain).join("\n");
