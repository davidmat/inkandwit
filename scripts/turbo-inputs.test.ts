/**
 * What a pull request runs (decision 1530, docs/operations.md): `--affected` picks a task when a file
 * it reads changed, and it only knows of a file outside the task's own package when turbo.json names it.
 * So a path to another part of the repository, written in a package's code, has to be there, or a
 * change to that file is first tested on `main`, where a failure stops every deploy.
 *
 * It reads paths written out (`../../docs/security.md`, an import, a glob). A path put together from
 * the repository's root cannot be followed: the packages in `BY_HAND` do that, and their lists in
 * turbo.json are kept by hand.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, matchesGlob, normalize } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = new URL("..", import.meta.url).pathname;
const MARK = "$TURBO_ROOT$/";

/** Packages that also build paths from the repository's root. */
const BY_HAND = ["scripts", "apps/api", "apps/site", "packages/i18n", "packages/sources"];

/** Paths in code that no test, type check or build reads. */
const NOT_READ: Record<string, string> = {
  "apps/web/screens/site-shots.ts": "a script run by hand, which writes there",
  "apps/extension/store/assets.ts": "a script run by hand; its imports are under typecheck",
  "scripts/capture-rules.test.ts": "made-up addresses the test refuses",
  "apps/web/src/boundary.test.ts": "a made-up import the test refuses",
  "apps/api/src/integrations/index.ts": "a sentence in a comment",
};

type Turbo = {
  futureFlags?: { affectedUsingTaskInputs?: boolean };
  globalDependencies: string[];
  tasks: Record<string, { inputs?: string[] }>;
};
const turbo = JSON.parse(readFileSync(join(ROOT, "turbo.json"), "utf8")) as Turbo;

const files = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 })
  .split("\n")
  .filter(Boolean);

const matches = new Map<string, Set<string>>();
/** The files a glob names. Each glob is asked about many times, and only once of any file. */
function matched(glob: string): Set<string> {
  let found = matches.get(glob);
  if (!found) {
    const start = glob.replace(/[*{?[!].*$/, "");
    found = new Set(files.filter((file) => file.startsWith(start) && matchesGlob(file, glob)));
    matches.set(glob, found);
  }
  return found;
}

type Manifest = {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const packages = new Map(
  files
    .filter((file) => /^((apps|packages)\/[^/]+|scripts|docs)\/package\.json$/.test(file))
    .map((file) => [dirname(file), JSON.parse(readFileSync(join(ROOT, file), "utf8")) as Manifest]),
);
const placeOf = new Map([...packages].map(([place, { name }]) => [name, place]));
const packageOf = (path: string) =>
  [...packages.keys()].find((place) => path === place || path.startsWith(`${place}/`));

/** The packages a package's tasks follow by themselves, through `^build`. */
function followed(place: string, seen = new Set<string>()): Set<string> {
  const { dependencies, devDependencies } = packages.get(place) as Manifest;
  for (const name of Object.keys({ ...dependencies, ...devDependencies })) {
    const next = placeOf.get(name);
    if (!next || seen.has(next)) continue;
    seen.add(next);
    followed(next, seen);
  }
  return seen;
}

/** The paths outside its own package that a file writes out, from the repository's root. */
function readsOutside(file: string, text: string): string[] {
  const own = packageOf(file);
  const found = new Set<string>();
  for (const [, written = ""] of text.matchAll(/["'`]!?((?:\.\.\/)+[^"'`\n]*)["'`]/g)) {
    const path = normalize(
      join(dirname(file), written.replace(/\?.*$/, "").replace(/\$\{.*$/, "")),
    );
    if (path.startsWith("..") || (own && (path === own || path.startsWith(`${own}/`)))) continue;
    const fixed = path.replace(/[*{].*$/, "");
    const real = [path, `${path}.ts`, `${path}.tsx`, fixed].find((at) =>
      existsSync(join(ROOT, at)),
    );
    if (real) found.add(real === fixed && fixed !== path ? path : real);
  }
  return [...found];
}

/** The files behind what is read for which no task of the package would be picked. */
function unfollowed(place: string, path: string, { globalDependencies, tasks }: Turbo): string[] {
  const { name } = packages.get(place) as Manifest;
  const globs = [
    ...globalDependencies,
    ...Object.entries(tasks)
      .filter(([task]) => task.startsWith(`${name}#`))
      .flatMap(([, { inputs = [] }]) => inputs)
      .filter((input) => input.startsWith(MARK))
      .map((input) => input.slice(MARK.length)),
  ];
  const others = followed(place);
  const directory = path.replace(/\/?$/, "/");
  const glob = /[*{]/.test(path);
  return files.filter((file) => {
    if (!(file === path || file.startsWith(directory) || (glob && matched(path).has(file))))
      return false;
    const owner = packageOf(file);
    if (owner && (owner === place || others.has(owner))) return false;
    return !globs.some((named) => matched(named).has(file));
  });
}

describe("what a pull request runs", () => {
  it("is decided by what each task reads", () => {
    expect(turbo.futureFlags?.affectedUsingTaskInputs).toBe(true);
  });

  it("follows every path one package writes to another part of the repository", () => {
    // Many files read the same path, and each look goes over the whole repository.
    const known = new Map<string, boolean>();
    const lost = (place: string, path: string) => {
      const key = `${place} ${path}`;
      if (!known.has(key)) known.set(key, unfollowed(place, path, turbo).length > 0);
      return known.get(key);
    };
    const missing = files
      .filter((file) => /\.(ts|tsx|mts|mjs|js)$/.test(file) && !(file in NOT_READ))
      .filter((file) => !/^(corpus|feed-corpus|listing-corpus)\/|\/fixtures\//.test(file))
      .flatMap((file) => {
        const place = packageOf(file);
        if (!place) return [];
        return readsOutside(file, readFileSync(join(ROOT, file), "utf8"))
          .filter((path) => !(path.endsWith("/") && BY_HAND.includes(place)))
          .filter((path) => lost(place, path))
          .map((path) => `${file} reads ${path}: name it in turbo.json`);
      });
    expect(missing).toEqual([]);
    // It reads every source file, and a busy runner's disk is slow.
  }, 30_000);

  it("finds a path that is not followed", () => {
    const test = "apps/mcp/test/skill.test.ts";
    const [skill = ""] = readsOutside(
      test,
      'import skill from "../../../skills/library/SKILL.md?raw"',
    );
    expect(skill).toBe("skills/library/SKILL.md");
    expect(unfollowed("apps/mcp", skill, turbo)).toEqual([]);
    expect(unfollowed("apps/mcp", skill, { ...turbo, tasks: {} })).toEqual([skill]);
  });

  it("names nothing that is not there", () => {
    const named = Object.values(turbo.tasks)
      .flatMap(({ inputs = [] }) => inputs)
      .filter((input) => input.startsWith(MARK))
      .map((input) => input.slice(MARK.length));
    for (const glob of [...turbo.globalDependencies, ...named])
      expect(matched(glob).size, glob).toBeGreaterThan(0);
  });
});
