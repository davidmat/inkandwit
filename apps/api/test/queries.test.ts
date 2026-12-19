/**
 * Every query on a table that holds one person's rows names the person (milestone 19, issue #55;
 * docs/data-model.md, "Scoping"). This reads the API's source: a statement that reads, changes or
 * deletes rows of such a table without `user_id` in it fails here, unless it is listed in
 * `EXCEPTIONS` with the reason it is safe. It finds the missing filter before anyone writes a
 * test for the route.
 *
 * It reads text, not meaning: a statement built from parts is judged with the parts that are
 * constants of the same file filled in, and a statement that names `user_id` is taken to filter
 * on it. The routes themselves are tried in `isolation.test.ts`.
 */
import { describe, expect, it } from "vitest";

const SOURCES: Record<string, string> = import.meta.glob("../src/**/*.ts", {
  query: "?raw",
  import: "default",
  eager: true,
});
const MIGRATIONS: Record<string, string> = import.meta.glob("../migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Tables with a `user_id` column, read from the migrations. */
function personalTables(): Set<string> {
  const tables = new Set<string>();
  for (const name of Object.keys(MIGRATIONS).sort()) {
    const sql = MIGRATIONS[name] as string;
    for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+) \(([\s\S]*?)\n\);/g))
      if (/\buser_id\b/.test(m[2] as string)) tables.add(m[1] as string);
    for (const m of sql.matchAll(/ALTER TABLE (\w+) ADD COLUMN user_id/g))
      tables.add(m[1] as string);
    for (const m of sql.matchAll(/DROP TABLE (?:IF EXISTS )?(\w+)/g)) tables.delete(m[1] as string);
    for (const m of sql.matchAll(/ALTER TABLE (\w+) RENAME TO (\w+)/g))
      if (tables.delete(m[1] as string)) tables.add(m[2] as string);
  }
  return tables;
}

interface Literal {
  text: string;
  line: number;
}

/** The string and template literals of a source file, comments left out. */
function literals(source: string): Literal[] {
  const found: Literal[] = [];
  let line = 1;
  let i = 0;
  const template = (): string => {
    // At the character after the opening backtick; returns the text up to the closing one.
    let text = "";
    while (i < source.length && source[i] !== "`") {
      if (source[i] === "\\") {
        text += source.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (source[i] === "$" && source[i + 1] === "{") {
        let depth = 1;
        let inner = "";
        i += 2;
        while (i < source.length && depth > 0) {
          if (source[i] === "`") {
            i++;
            inner += `\`${template()}\``;
            continue;
          }
          if (source[i] === "{") depth++;
          if (source[i] === "}") depth--;
          if (source[i] === "\n") line++;
          if (depth > 0) inner += source[i];
          i++;
        }
        text += `\${${inner}}`;
        continue;
      }
      if (source[i] === "\n") line++;
      text += source[i++];
    }
    i++;
    return text;
  };
  // The last character that was not a space: a `/` after one of these starts a regular expression.
  let last = "";
  while (i < source.length) {
    const c = source[i] as string;
    if (c === "\n") line++;
    if (
      c === "/" &&
      source[i + 1] !== "/" &&
      source[i + 1] !== "*" &&
      "(,=:[!&|?{};\n".includes(last || "\n")
    ) {
      // A regular expression may hold quotes and backticks: skip to its end.
      let inClass = false;
      i++;
      while (i < source.length && (source[i] !== "/" || inClass) && source[i] !== "\n") {
        if (source[i] === "\\") i++;
        else if (source[i] === "[") inClass = true;
        else if (source[i] === "]") inClass = false;
        i++;
      }
      i++;
      last = "/";
      continue;
    }
    if (c.trim()) last = c;
    if (c === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      line += source.slice(i, end).split("\n").length - 1;
      i = end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const start = line;
      let text = "";
      i++;
      while (i < source.length && source[i] !== c && source[i] !== "\n") {
        if (source[i] === "\\") text += source[i++];
        text += source[i++];
      }
      i++;
      found.push({ text, line: start });
      continue;
    }
    if (c === "`") {
      const start = line;
      i++;
      found.push({ text: template(), line: start });
      continue;
    }
    i++;
  }
  return found;
}

/** `const name = <literal>` of a file, to fill into the statements built from them. */
function constants(source: string): Map<string, string> {
  const named = new Map<string, string>();
  for (const m of source.matchAll(/\bconst (\w+)(?::[^=]+)? =\s*(?:"([^"\n]*)"|`([^`]*)`)/g))
    named.set(m[1] as string, (m[2] ?? m[3]) as string);
  return named;
}

function filled(text: string, named: Map<string, string>, depth = 0): string {
  if (depth > 3) return text;
  return text.replace(/\$\{(\w+)\}/g, (all, name: string) =>
    named.has(name) ? filled(named.get(name) as string, named, depth + 1) : all,
  );
}

/** What a statement is known by in `EXCEPTIONS`: its file and its first words. */
function unfiltered(): string[] {
  const tables = personalTables();
  const out: string[] = [];
  for (const path of Object.keys(SOURCES).sort()) {
    const source = SOURCES[path] as string;
    const named = constants(source);
    for (const literal of literals(source)) {
      const sql = filled(literal.text, named).replace(/\s+/g, " ").trim();
      if (!/\b(SELECT|UPDATE|DELETE FROM)\b/.test(sql)) continue;
      const reached = [...sql.matchAll(/\b(?:FROM|JOIN|UPDATE)\s+(\w+)/g)]
        .map((m) => m[1] as string)
        .filter((table) => tables.has(table));
      if (reached.length === 0 || /\buser_id\b/.test(sql)) continue;
      out.push(`${path.replace("../src/", "")}: ${sql.slice(0, 90)}`);
    }
  }
  return out;
}

/** Why a statement without `user_id` is safe. */
const REASONS = {
  secret:
    "found by a secret only its owner holds (a session, ticket, code or invite token), or swept by its expiry",
  admin: "invites are the admin's, not a member's",
  parent: "reached by the id of a row this code read or wrote for this person in the same call",
  everyone: "a background step over every account, which hands each row to its own person",
  part: "a part of a larger statement that names the person",
  built: "built from a list of conditions, and the first one names the person",
} as const;

const EXCEPTIONS: Record<string, keyof typeof REASONS> = {
  "admin.ts: SELECT i.id, i.note, i.created_at, i.expires_at, i.used_at, i.revoked_at, u.name AS used_b":
    "parent",
  "admin.ts: UPDATE invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL":
    "admin",
  "assistant-service.ts: DELETE FROM assistant_sign_ins WHERE expires_at < ?": "secret",
  "assistant-service.ts: UPDATE assistant_sign_ins SET used_at = ? WHERE ticket_hash = ? AND used_at IS NULL":
    "secret",
  "auth.ts: DELETE FROM sessions WHERE expires_at < ?": "secret",
  "auth.ts: DELETE FROM auth_challenges WHERE expires_at < ?": "secret",
  "auth.ts: UPDATE invites SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL AND revoked_a":
    "secret",
  "auth.ts: UPDATE invites SET used_at = NULL, used_by = NULL WHERE id = ? AND used_at = ? AND used_by":
    "secret",
  "auth.ts: UPDATE credentials SET counter = ?, last_used_at = ? WHERE id = ?": "secret",
  "auth.ts: DELETE FROM sessions WHERE token_hash = ?": "secret",
  "bench-service.ts: DELETE FROM bench_sign_ins WHERE expires_at < ?": "secret",
  "cards.ts: EXISTS (SELECT 1 FROM acquisitions WHERE id = ? AND state = 'withdrawn' AND updated_at = ?":
    "part",
  "cards.ts: EXISTS (SELECT 1 FROM cards WHERE id = ? AND data = ?)": "part",
  "collections.ts: EXISTS (SELECT 1 FROM collection_items WHERE id = ?)": "part",
  "encyclopedia/actions.ts: SELECT MAX(revision) AS n FROM page_revisions WHERE page_id = ?":
    "parent",
  "encyclopedia/actions.ts: EXISTS (SELECT 1 FROM page_links WHERE id = ? AND deleted_at IS NULL AND (source_page_id =":
    "part",
  "encyclopedia/actions.ts: EXISTS (SELECT 1 FROM page_links WHERE id = ? AND source_page_id = ? AND target_page_id = ":
    "part",
  "encyclopedia/compile.ts: EXISTS (SELECT 1 FROM pages WHERE id = ?)": "part",
  "encyclopedia/compile.ts: SELECT (SELECT data FROM renditions r WHERE r.item_id = ? AND r.kind = 'key_points' AND r.":
    "parent",
  "encyclopedia/pages.ts: (EXISTS (SELECT 1 FROM page_citations c0 WHERE c0.page_id = ${alias}.id AND c0.revision = ":
    "part",
  "encyclopedia/pending.ts: EXISTS (SELECT 1 FROM pages WHERE id = ?)": "part",
  "enrichment.ts: UPDATE renditions SET updated_at = ?, generator = ? WHERE item_id = ? AND kind = 'summary'":
    "everyone",
  "enrichment.ts: SELECT generator FROM renditions WHERE item_id = ? AND kind = 'summary'":
    "everyone",
  "enrichment.ts: SELECT COUNT(*) AS n FROM renditions r JOIN items i ON i.id = r.item_id WHERE r.kind = 'su":
    "everyone",
  "extension-sign-in.ts: DELETE FROM extension_sign_ins WHERE expires_at < ?": "secret",
  "extension-sign-in.ts: DELETE FROM sessions WHERE token_hash = ? AND client = 'extension'":
    "secret",
  "periodicals.ts: (SELECT COUNT(*) FROM entries e WHERE e.source_id = sources.id AND e.deleted_at IS NULL AN":
    "part",
  "periodicals.ts: SELECT e.id, e.source_id, e.url, e.title, e.author, e.published_at, e.summary, e.state, e.":
    "built",
  'periodicals.ts: SELECT e.id FROM entries e WHERE ${conditions.join(" AND ")}': "built",
  "periodicals.ts: UPDATE entries SET read_at = ?, updated_at = ? WHERE id IN (SELECT id FROM entries WHERE s":
    "parent",
  "periodicals.ts: SELECT id, key, content_hash, state, deleted_at FROM entries WHERE source_id = ? AND key I":
    "parent",
  "periodicals.ts: UPDATE sources SET next_check_at = ? WHERE id IN (SELECT value FROM json_each(?))":
    "everyone",
  "periodicals.ts: SELECT id FROM entries WHERE state IN ('unread', 'read') AND expires_at <= ? AND deleted_a":
    "everyone",
  "periodicals.ts: DELETE FROM entry_contents WHERE entry_id IN (SELECT id FROM entries WHERE state IN ('unre":
    "everyone",
  "periodicals.ts: UPDATE entries SET state = 'expired', content = NULL, updated_at = ? WHERE id IN (SELECT i":
    "everyone",
  "publicist.ts: (${alias}.deleted_at IS NULL AND ${alias}.not_for_publication = 0 AND ${alias}.do_not_proc":
    "part",
  "publicist.ts: p.id, p.angle, p.why_now, p.format, p.topic, p.claims, p.support, p.state, p.verdicts, p.c":
    "part",
  "push.ts: DELETE FROM push_devices WHERE id = ?": "parent",
  "push.ts: UPDATE push_devices SET last_push_at = ? WHERE id = ?": "parent",
  // A browser's push address is known only to that browser and its push service.
  "push.ts: SELECT * FROM push_devices WHERE endpoint = ?": "secret",
  "reembed.ts: SELECT model, SUM(done) AS done, SUM(total) AS total, MIN(started_at) AS started, SUM(fini":
    "everyone",
  'search.ts: SELECT i.title, i.url FROM items i WHERE ${conditions.join(" AND ")}': "built",
};

describe("queries name the person", () => {
  it("finds the tables that hold one person's rows", () => {
    const tables = personalTables();
    for (const table of ["items", "highlights", "pages", "usage", "sessions", "push_devices"])
      expect(tables.has(table), table).toBe(true);
    for (const table of ["x_captures", "ai_settings", "job_runs"])
      expect(tables.has(table), table).toBe(false);
  });

  it("reads statements out of the source", () => {
    const sample = [
      'const due = "SELECT id FROM entries WHERE x = 1";',
      '// db.prepare("SELECT * FROM items")',
      "db.prepare(`UPDATE entries SET a = 1 WHERE id IN (${due}) AND ${other(`x`)}`)",
    ].join("\n");
    const texts = literals(sample).map((l) => filled(l.text, constants(sample)));
    expect(texts).toContain(
      "UPDATE entries SET a = 1 WHERE id IN (SELECT id FROM entries WHERE x = 1) AND ${other(`x`)}",
    );
    expect(texts.some((t) => t.includes("SELECT * FROM items"))).toBe(false);
  });

  it("every statement on a personal table names the person, or is listed with its reason", () => {
    const found = unfiltered();
    expect(found.filter((statement) => !(statement in EXCEPTIONS))).toEqual([]);
    // An exception whose statement is gone or changed is removed, so the list stays true.
    expect(Object.keys(EXCEPTIONS).filter((statement) => !found.includes(statement))).toEqual([]);
  });
});
