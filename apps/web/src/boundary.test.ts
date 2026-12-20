// @vitest-environment node
/**
 * The web app talks to the API only through the generated client (decision 204): no imports of
 * the API's code, and no network calls of its own outside `api.ts`, which wraps the client. The
 * service worker (`sw.ts`) answers the app's own requests and makes none of its own.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL(".", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** Module specifiers a file imports. */
const imports = (code: string) =>
  [...code.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1] as string);

/** Specifiers that reach into the API's code rather than through the client. */
const INTERNAL = /(^|\/)apps\/api(\/|$)|^@library\/api(?!-client)|^\.\.\/\.\.\//;
/** Ways of calling a server other than the client. */
const NETWORK = /\bfetch\(|XMLHttpRequest|sendBeacon|new EventSource|new WebSocket/;

describe("the web app's boundary", () => {
  const files = sources(root);

  it("imports nothing from the API's internals", () => {
    const offenders = files.flatMap((file) =>
      imports(readFileSync(file, "utf8"))
        .filter((spec) => INTERNAL.test(spec))
        .map((spec) => `${relative(root, file)}: ${spec}`),
    );
    expect(offenders).toEqual([]);
  });

  it("calls the API only through the generated client in api.ts", () => {
    const offenders = files
      // The service worker only passes on requests the app made (decision 524).
      .filter((file) => !["api.ts", "sw.ts"].includes(relative(root, file)))
      .filter((file) => NETWORK.test(readFileSync(file, "utf8")))
      .map((file) => relative(root, file));
    expect(offenders).toEqual([]);
    expect(readFileSync(join(root, "api.ts"), "utf8")).toContain('from "@library/api-client"');
  });

  it("would catch an internal import or a stray fetch", () => {
    expect(
      imports('import { app } from "../../api/src/index";').some((s) => INTERNAL.test(s)),
    ).toBe(true);
    expect(imports('import { Item } from "@library/api";').some((s) => INTERNAL.test(s))).toBe(
      true,
    );
    expect(
      imports('import { createClient } from "@library/api-client";').some((s) => INTERNAL.test(s)),
    ).toBe(false);
    expect(NETWORK.test('await fetch("/items")')).toBe(true);
  });
});

describe("every date in the app (decision 831)", () => {
  // A date written out by the browser: only `when.tsx` asks for one, so the app says dates and
  // ages one way. A number's `toLocaleString()` is not a date, and
  // `Intl.DateTimeFormat().resolvedOptions()` only reads the time zone.
  const FORMATS =
    /toLocaleDateString\(|toLocaleTimeString\(|new Intl\.DateTimeFormat\(|Intl\.RelativeTimeFormat|new Date\([^)]*\)\s*\.toLocaleString\(|toDateString\(|toUTCString\(/;

  it("goes through the one formatter", () => {
    const offenders = sources(root)
      .filter((file) => relative(root, file) !== "when.tsx")
      .flatMap((file) =>
        readFileSync(file, "utf8")
          .split("\n")
          .flatMap((line, index) =>
            FORMATS.test(line) ? [`${relative(root, file)}:${index + 1}: ${line.trim()}`] : [],
          ),
      );
    expect(offenders).toEqual([]);
  });
});
