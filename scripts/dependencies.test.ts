/**
 * What the app stands on that is not finished (docs/architecture.md, "Young dependencies",
 * decision 1088): each such package is in that list with its reason, and is asked for in one
 * exact version, so that it changes only when somebody means it to.
 */
import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const wanted = globSync("{.,docs,scripts,apps/*,packages/*}/package.json", { cwd: ROOT }).flatMap(
  (file) => {
    const { dependencies, devDependencies } = JSON.parse(readFileSync(`${ROOT}/${file}`, "utf8"));
    return Object.entries<string>({ ...dependencies, ...devDependencies }).map(
      ([name, version]) => ({ file, name, version }),
    );
  },
);

const page = readFileSync(`${ROOT}/docs/architecture.md`, "utf8");
const section = page.split("\n## ").find((part) => part.startsWith("Young dependencies")) ?? "";
const listed = section
  .split("\n")
  .filter((line) => line.startsWith("| `"))
  .flatMap((line) =>
    [...(line.split("|")[1] ?? "").matchAll(/`([^`]+)`/g)].map(([, name]) => name),
  );

describe("young dependencies", () => {
  it("lists every package that is asked for in a pre-release version", () => {
    const early = wanted.filter(({ version }) => /\d-[a-z]/i.test(version));
    expect(early.filter(({ name }) => !listed.includes(name))).toEqual([]);
  });

  it("lists only packages the app uses", () => {
    expect(listed.length).toBeGreaterThan(5);
    expect(listed.filter((name) => !wanted.some((want) => want.name === name))).toEqual([]);
  });

  it("asks for each in one exact version, the same everywhere", () => {
    for (const name of listed) {
      const versions = new Set(wanted.filter((w) => w.name === name).map((w) => w.version));
      expect([name, ...versions]).toEqual([
        name,
        expect.stringMatching(/^\d+\.\d+\.\d+(-[\w.]+)?$/),
      ]);
    }
  });
});
