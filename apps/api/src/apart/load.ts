/**
 * A package of `scripts/apart.ts`, read when it is first used (decision 1603). Its address is put
 * together first, and not written in the `import`, so that the bundler leaves the import as it is:
 * it would look for a file, or for files that fit a template, and put them in the main file.
 */
export function load<T>(file: string): Promise<T> {
  const address = ["./", file, ".mjs"].join("");
  return import(address) as Promise<T>;
}
