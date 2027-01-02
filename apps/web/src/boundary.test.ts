// @vitest-environment node
/**
 * The web app talks to the API only through the generated client (decision 204): no imports of
 * the API's code, and no network calls of its own outside `api.ts` and `api/`, which wrap the
 * client. The service worker (`sw.ts`) answers the app's own requests and makes none of its own.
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

  it("calls the API only through the generated client, in api.ts and api/", () => {
    const offenders = files
      // The service worker only passes on requests the app made (decision 524).
      .filter((file) => !["api.ts", "sw.ts"].includes(relative(root, file)))
      .filter((file) => !relative(root, file).startsWith("api/"))
      .filter((file) => NETWORK.test(readFileSync(file, "utf8")))
      .map((file) => relative(root, file));
    expect(offenders).toEqual([]);
    expect(readFileSync(join(root, "api", "core.ts"), "utf8")).toContain(
      'from "@library/api-client"',
    );
  });

  it("loads the painters of code and formulas on demand, and the Encyclopedia no renderer (#896)", () => {
    const named = files.flatMap((file) =>
      imports(readFileSync(file, "utf8")).map((spec) => ({ file: relative(root, file), spec })),
    );
    // `@library/reader/lazy` brings the two libraries once a text needs them; `painted` holds them.
    expect(
      named.filter(({ spec }) => /^(katex|highlight\.js)|^@library\/reader\/painted$/.test(spec)),
    ).toEqual([]);
    expect(
      named
        .filter(({ file, spec }) => /^Encyclopedia/.test(file) && /^@library\/reader/.test(spec))
        .filter(({ spec }) => !/\/(page|text)$/.test(spec)),
    ).toEqual([]);
  });

  it("has no admin page and asks the API for nothing of an admin's (decision 871)", () => {
    // The admin's work is the portal's, a site of its own (decision 762). What the app keeps is
    // the step before the portal's sign-in (`/admin-sign-in`) and, for an admin, a link there.
    const ADMIN = /["'`]\/admin(?![-\w])/;
    const offenders = files
      .filter((file) => ADMIN.test(readFileSync(file, "utf8")))
      .map((file) => relative(root, file));
    expect(offenders).toEqual([]);
    expect(ADMIN.test('client.GET("/admin/ai")')).toBe(true);
    expect(ADMIN.test("createFileRoute('/admin')")).toBe(true);
    expect(ADMIN.test('"/admin-sign-in"')).toBe(false);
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
  // ages one way. Every way of asking is refused, whatever it is called on: a source check cannot
  // tell a date from a number, so the calls that are not dates are listed, each with what it is.
  const FORMATS =
    /\.toLocale(?:Date|Time)?String\(|Intl\s*\.\s*(?:DateTimeFormat|RelativeTimeFormat)|\.to(?:Date|UTC|GMT)String\(/;
  const NOT_DATES: [file: string, line: string, what: string][] = [
    ["numbers.ts", "export const number = (n: number) => n.toLocaleString(locale());", "a number"],
    [
      "Membership.tsx",
      'n === null ? "–" : n.toLocaleString(locale(), { style: "percent", maximumFractionDigits: 0 });',
      "a share of a hundred",
    ],
    [
      "push.ts",
      'timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",',
      "the device's time zone, read and not written",
    ],
  ];
  const formatted = (file: string, code: string) =>
    code.split("\n").flatMap((line, index) => {
      const allowed = NOT_DATES.some(([f, l]) => f === file && l === line.trim());
      return FORMATS.test(line) && !allowed ? [`${file}:${index + 1}: ${line.trim()}`] : [];
    });

  it("goes through the one formatter", () => {
    const files = sources(root).filter((file) => relative(root, file) !== "when.tsx");
    const offenders = files.flatMap((file) =>
      formatted(relative(root, file), readFileSync(file, "utf8")),
    );
    expect(offenders).toEqual([]);
    // The list holds nothing that is no longer in the source.
    for (const [file, line] of NOT_DATES)
      expect(readFileSync(join(root, file), "utf8"), file).toContain(line);
  });

  it("would catch a date written out any other way", () => {
    for (const code of [
      "new Date(row.at).toLocaleDateString()",
      "new Date(row.at()).toLocaleString()",
      "new Date(Date.now()).toLocaleString()",
      "const said = date.toLocaleString();",
      'when.toLocaleTimeString([], { timeStyle: "short" })',
      'Intl.DateTimeFormat("en", { month: "long" }).format(at)',
      "new Intl.DateTimeFormat(undefined, options)",
      'new Intl.RelativeTimeFormat("en").format(-1, "day")',
      "date.toDateString()",
      "date.toUTCString()",
    ])
      expect(formatted("Page.tsx", code), code).toHaveLength(1);
    // A call on the list is let through only in its own file.
    const [, number] = NOT_DATES[0] as [string, string, string];
    expect(formatted("numbers.ts", number)).toEqual([]);
    expect(formatted("Page.tsx", number)).toHaveLength(1);
  });
});

describe("a list of items", () => {
  it("draws the rows of the Library, a Collection and a Topic with one component (#878)", () => {
    const files = sources(root);
    for (const page of ["Library.tsx", "Collections.tsx", "Encyclopedia.tsx"]) {
      const code = readFileSync(join(root, page), "utf8");
      expect(code, page).toContain("<ActionRow");
    }
    // By itself the row is drawn in Deleted, whose rows have no moves, and for a source's one item.
    const bare = files.flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/<ItemRow\b/g)].map(() => relative(root, file)),
    );
    expect([...new Set(bare)].sort()).toEqual([
      "Deleted.tsx",
      "Encyclopedia.tsx",
      "ItemActions.tsx",
    ]);
  });
});
