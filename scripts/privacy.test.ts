/**
 * The privacy records (milestone 20, criteria 9, 11 and 12; docs/privacy-records.md) say who
 * handles members' data, which cookies are set and for which reasons stored data may be read.
 * These tests hold the page to the configuration and the code, so a new provider, service or
 * cookie does not ship unnamed.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const page = read("docs/privacy-records.md");

/** A section of the page, from its heading to the next of the same level. */
function section(title: string): string {
  const found = page.split(/^## /m).find((part) => part.startsWith(`${title}\n`));
  if (!found) throw new Error(`docs/privacy-records.md has no section "${title}"`);
  return found;
}

/** The cells of every table row in a section, without the heads and their rules. */
const rows = (text: string) =>
  text
    .split("\n")
    .filter((line, i, all) => line.startsWith("| ") && !all[i + 1]?.startsWith("|---"))
    .map((line) =>
      line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim()),
    );

/** The names in an array or object of a source file, by the constant's own text. */
function constant(path: string, name: string): string {
  const found = read(path).match(
    new RegExp(`${name}\\b[^=]*= ([\\[{][\\s\\S]*?)\\n?[\\]}](?: as const)?;`),
  );
  if (!found?.[1]) throw new Error(`${path} has no ${name}`);
  return found[1];
}

describe("who else handles the data", () => {
  const listed = new Set(
    rows(section("Who else handles the data")).flatMap(
      (cells) => cells[1]?.split(",").map((name) => name.trim()) ?? [],
    ),
  );

  it("names every model provider an admin can choose", () => {
    const { models } = JSON.parse(read("apps/api/config/models.json")) as {
      models: { label: string; provider: string; kind: string }[];
    };
    // The gateway is Cloudflare's; the company that searches is the entry itself.
    const companies = new Set(
      models.map((model) => (model.kind === "search" ? model.label : model.provider)),
    );
    expect(companies.size).toBeGreaterThan(4);
    for (const company of companies) expect([...listed], company).toContain(company);
  });

  it("names the provider of every model a workload starts with", () => {
    const providers: Record<string, string> = {
      "@cf": "Workers AI",
      anthropic: "Anthropic",
      openai: "OpenAI",
      google: "Google",
      xai: "xAI",
      exa: "Exa",
      linkup: "Linkup",
      ceramic: "Ceramic",
    };
    const models = [
      ...read("apps/api/wrangler.jsonc").matchAll(/"(?:model|fallback)": "([^"]+)"/g),
    ].map((match) => match[1] as string);
    expect(models.length).toBeGreaterThan(5);
    for (const model of models) {
      const provider = providers[model.split("/")[0] as string];
      expect(provider, `${model} is from no provider this test knows`).toBeDefined();
      expect([...listed], model).toContain(provider);
    }
  });

  it("names every outside service the app calls", () => {
    const services = [
      ...constant("packages/schema/src/portal.ts", "export const INTEGRATIONS").matchAll(
        /"(\w+)"/g,
      ),
    ].map((match) => match[1] as string);
    expect(services.length).toBeGreaterThan(4);
    const words = read("apps/admin/src/words.ts");
    for (const service of services) {
      const name = words.match(new RegExp(`\\n  ${service}: \\{\\n    name: "([^"]+)"`))?.[1];
      expect(name, service).toBeDefined();
      expect([...listed], service).toContain(name);
    }
  });

  it("is told to members: the privacy policy names every company in use or on offer", () => {
    const policy = read("apps/site/privacy.html");
    for (const [company] of rows(section("Who else handles the data"))) {
      if (company?.startsWith("Sites ")) continue;
      for (const name of (company as string).replace(", Inc.", "").split(", "))
        expect(policy, name).toContain(name);
    }
  });

  it("is told to members: the web search provider in use is the one the policy describes", () => {
    const providers = new Set(
      [...read("apps/api/wrangler.jsonc").matchAll(/"websearch": \{ "model": "(\w+)"/g)].map(
        (match) => match[1],
      ),
    );
    expect(providers.size).toBe(1);
    const described = read("apps/site/privacy.html").match(
      /<strong>(\w+)<\/strong> receives the Librarian&rsquo;s searches/,
    )?.[1];
    expect(described?.toLowerCase()).toBe([...providers][0]);
  });
});

describe("cookies", () => {
  const allowed = rows(section("Cookies")).map(([name]) => (name as string).replaceAll("`", ""));

  const sources = readdirSync(new URL("../apps/", import.meta.url)).flatMap((app) => {
    try {
      return (
        readdirSync(new URL(`../apps/${app}/src/`, import.meta.url), {
          recursive: true,
        }) as string[]
      )
        .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
        .map((file) => ({
          file: `apps/${app}/src/${file}`,
          text: read(`apps/${app}/src/${file}`),
        }));
    } catch {
      return [];
    }
  });

  it("are only the ones on the list, each needed to sign in", () => {
    const set: string[] = [];
    for (const { file, text } of sources) {
      // A cookie is set through Hono's `setCookie` with a named constant, and in no other way.
      expect(text, file).not.toMatch(/["'`]Set-Cookie["'`]/i);
      expect(text, file).not.toMatch(/document\.cookie\s*=|cookieStore\.set|setSignedCookie/);
      for (const [, given] of text.matchAll(/\bsetCookie\(\s*c,\s*([\w.]+)/g)) {
        const names = text.match(new RegExp(`const ${given}\\b[^;]*;`))?.[0];
        expect(
          names,
          `${file} sets a cookie whose name is not in the file: ${given}`,
        ).toBeDefined();
        set.push(
          ...[...(names as string).matchAll(/"(__Host-[\w-]+)"/g)].map((m) => m[1] as string),
        );
      }
      // Every call was understood: none names its cookie in another way.
      expect(text.match(/\bsetCookie\((?!\s*c,\s*[\w.]+)/g), file).toBeNull();
    }
    expect([...new Set(set)].sort()).toEqual([...allowed].sort());
  });

  it("are not set by the landing page, which is files only", () => {
    const config = read("apps/site/wrangler.jsonc");
    expect(config).not.toMatch(/"main":/);
    expect(read("apps/site/public/_headers")).not.toMatch(/set-cookie/i);
  });
});

describe("reading stored data", () => {
  it("has the reasons and the stores the portal's form offers, and no other", () => {
    const rule = section("Reading stored data");
    const named = [...rule.matchAll(/\(`(\w+)`\)/g)].map((match) => match[1]);
    const offered = ["OUTSIDE_REASONS", "OUTSIDE_STORES"].flatMap((name) =>
      [
        ...constant("packages/schema/src/portal.ts", `export const ${name}`).matchAll(/"(\w+)"/g),
      ].map((match) => match[1]),
    );
    expect(named.sort()).toEqual(offered.sort());
  });
});
