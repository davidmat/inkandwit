/**
 * Seven surfaces print the Riso look, and each holds a copy of the tokens it uses, because each is
 * a Worker, a page or a shadow root with a stylesheet of its own. Copies went stale (#408): the
 * muted ink of decision 797 reached the web app alone, the link's ink in the dark theme (decision
 * 794) never reached the portal or the bench, and the connector's Approve button kept an ink on
 * pink at 3.7:1. So every colour a surface declares under a token's name is read here against
 * `docs/design/riso-tokens.json`, in light and in dark.
 */
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

/** Where each surface declares its tokens. */
const SURFACES: Record<string, string> = {
  "the web app": "apps/web/src/styles/tokens.css",
  "the landing page": "apps/site/src/site.css",
  "the admin portal": "apps/admin/public/admin.css",
  "the bench": "apps/bench/public/bench.css",
  "the connector's sign-in pages": "apps/mcp/src/oauth.ts",
  "the extension": "apps/extension/src/ui.ts",
  "the docs site": "docs/.vitepress/theme/docs.css",
};

/** The short names a surface gives a token where its whole stylesheet is one string. */
const SHORT: Record<string, string> = {
  raised: "paper-raised",
  muted: "ink-muted",
  line: "ink-line",
};

/**
 * A copy that differs on purpose, as "surface: token", with the reason. None today: the extension
 * kept the earlier muted ink until its own new version for the Chrome Web Store (#392).
 */
const KEPT: Record<string, string> = {};

type Scheme = "light" | "dark";
type Token = { name: string; value: Record<Scheme, string> };

/** Every token of the file that has a value for each theme, by name. */
function tokensOf(node: unknown, found = new Map<string, Record<Scheme, string>>()) {
  if (Array.isArray(node)) for (const child of node) tokensOf(child, found);
  else if (node && typeof node === "object") {
    const { name, value } = node as Partial<Token>;
    if (typeof name === "string" && value && typeof value.light === "string")
      found.set(name, value);
    for (const child of Object.values(node)) tokensOf(child, found);
  }
  return found;
}

/** One spelling for a value: no spaces, lower case, six digits for a colour written with three. */
const plain = (value: string) =>
  value
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/, "#$1$1$2$2$3$3");

/** The stretches of a stylesheet that hold the dark theme: its media query, `data-theme` and VitePress's `.dark`. */
function darkParts(css: string): [number, number][] {
  const parts: [number, number][] = [];
  for (const match of css.matchAll(
    /prefers-color-scheme:\s*dark\)|\[data-theme="?dark"?\]|^\.dark(?= \{)/gm,
  )) {
    const open = css.indexOf("{", match.index);
    let depth = 1;
    let at = open + 1;
    for (; depth > 0 && at < css.length; at++)
      depth += css[at] === "{" ? 1 : css[at] === "}" ? -1 : 0;
    parts.push([open, at]);
  }
  return parts;
}

/** What a surface declares under a token's name, with the theme each declaration is for. */
function declared(css: string, tokens: Map<string, Record<Scheme, string>>) {
  const dark = darkParts(css);
  const out: { token: string; scheme: Scheme; value: string }[] = [];
  for (const match of css.matchAll(/--([a-z-]+):\s*([^;}]+)/g)) {
    const token = SHORT[match[1] as string] ?? (match[1] as string);
    const value = plain(match[2] as string);
    // A part of a page may point a token at another one (the focus ring on the plate).
    if (!tokens.has(token) || value.startsWith("var(")) continue;
    const at = match.index;
    out.push({ token, value, scheme: dark.some(([a, b]) => a < at && at < b) ? "dark" : "light" });
  }
  return out;
}

describe("the tokens every surface prints", async () => {
  const tokens = tokensOf(JSON.parse(await read("docs/design/riso-tokens.json")));

  it.each(Object.entries(SURFACES))(
    "%s holds the values of the tokens file",
    async (surface, path) => {
      const found = declared(await read(path), tokens);
      // The surface is read at all: each declares its paper and its inks, in both themes.
      expect(found.filter((d) => d.token === "ink-muted").map((d) => d.scheme)).toEqual(
        expect.arrayContaining(["light", "dark"]),
      );
      const stale = found
        .filter((d) => !KEPT[`${surface}: ${d.token}`])
        .filter((d) => d.value !== plain((tokens.get(d.token) as Record<Scheme, string>)[d.scheme]))
        .map((d) => `${d.token} in ${d.scheme}: ${d.value}`);
      expect(stale).toEqual([]);
    },
  );

  it("keeps no exception that is no longer one", async () => {
    for (const key of Object.keys(KEPT)) {
      const [surface, token] = key.split(": ") as [string, string];
      const found = declared(await read(SURFACES[surface] as string), tokens);
      const differs = found.some(
        (d) =>
          d.token === token &&
          d.value !== plain((tokens.get(token) as Record<Scheme, string>)[d.scheme]),
      );
      expect(differs, `${key} holds the file's values now: remove it from KEPT`).toBe(true);
    }
  });

  it("keeps every ground, text and line a pure grey (decision 1200)", () => {
    const neutral = ["paper", "paper-raised", "tint", "ink", "ink-reading", "ink-muted"].concat([
      "ink-line",
      "line-control",
      "hairline",
      "skeleton",
    ]);
    for (const name of neutral)
      for (const scheme of ["light", "dark"] as const) {
        const value = plain((tokens.get(name) as Record<Scheme, string>)[scheme]);
        expect(value, `${name} in ${scheme}`).toMatch(/^#([0-9a-f]{2})\1\1$/);
      }
  });

  it("says in the tokens file that every surface prints the muted ink", async () => {
    const muted = JSON.stringify(JSON.parse(await read("docs/design/riso-tokens.json")));
    expect(muted).toContain("the connector's sign-in pages and the extension print these values");
    expect(muted).not.toContain("#3a55b8");
  });
});
