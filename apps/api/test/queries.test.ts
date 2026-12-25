/**
 * A check of the API's source for statements that forget the person (milestone 19, issue #55;
 * docs/data-model.md, "Scoping"). A statement that reads, changes or deletes rows of a table with
 * a `user_id` column, and compares `user_id` to nothing, fails here unless it is listed in
 * `EXCEPTIONS` with the reason it is safe. It finds the forgotten filter before anyone writes a
 * test for the route.
 *
 * What it does not show: it reads text and runs nothing. A statement built from parts is judged
 * with the parts that are constants of the same file filled in. A statement that compares
 * `user_id` once passes, so a join that filters one table and reaches a second by a wrong key is
 * not caught here. That every route, tool and run keeps to its own library is shown by running
 * them, in `isolation.test.ts` and `librarian-isolation.test.ts`.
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

/** A short fingerprint of a whole statement, so two that start alike are told apart. */
function fingerprint(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * A statement without what its `SET` assigns, up to the `WHERE` or `RETURNING` of the same
 * statement: `SET user_id = ?` writes the person and chooses no row.
 */
function withoutAssignments(sql: string): string {
  let out = "";
  let i = 0;
  const word = (at: number, pattern: RegExp) =>
    (at === 0 || /\W/.test(sql[at - 1] as string)) && pattern.test(sql.slice(at, at + 10));
  while (i < sql.length) {
    if (!word(i, /^SET\b/i)) {
      out += sql[i++];
      continue;
    }
    let depth = 0;
    i += 3;
    while (i < sql.length) {
      const c = sql[i] as string;
      if (c === "(") depth++;
      else if (c === ")" && depth-- === 0) break;
      else if (depth === 0 && word(i, /^(WHERE|RETURNING)\b/i)) break;
      i++;
    }
    out += "SET ";
  }
  return out;
}

/**
 * Whether a statement compares `user_id` to something (`user_id = ?`, `x.user_id IN (...)`,
 * `= x.user_id`). `user_id` in a select list, in an insert's columns or in what an update sets
 * compares nothing.
 */
function comparesPerson(sql: string): boolean {
  return /\buser_id\s*(=|IN\b)|=\s*(\w+\.)?user_id\b/i.test(withoutAssignments(sql));
}

/**
 * What a statement is known by in `EXCEPTIONS`: its file, its first words and the fingerprint of
 * all of it.
 */
function unfiltered(): string[] {
  const tables = personalTables();
  const out: string[] = [];
  for (const path of Object.keys(SOURCES).sort()) {
    const source = SOURCES[path] as string;
    const named = constants(source);
    for (const literal of literals(source)) {
      const sql = filled(literal.text, named).replace(/\s+/g, " ").trim();
      if (!/\b(SELECT|UPDATE|DELETE FROM)\b/.test(sql)) continue;
      const reached = [...sql.matchAll(/\b(?:FROM|JOIN|UPDATE)\s+(\w+)/g)].some((m) =>
        tables.has(m[1] as string),
      );
      if (!reached || comparesPerson(sql)) continue;
      out.push(`${path.replace("../src/", "")}: ${sql.slice(0, 90)} #${fingerprint(sql)}`);
    }
  }
  return [...new Set(out)];
}

/** Why a statement without `user_id` is safe. */
const REASONS = {
  secret:
    "found by a secret only its owner holds (a session, ticket, code or invite token), or swept by its expiry",
  admin:
    "an admin's view of every invite, or an admin's change to an account, through the admin's own door",
  parent: "reached by the id of a row this code read or wrote for this person in the same call",
  everyone: "a background step over every account, which hands each row to its own person",
  part: "a part of a larger statement that names the person",
  built: "built from a list of conditions, and the first one names the person",
  removal:
    "the removals step, on invites that name an account being deleted: the unused ones it made go, a used one loses its id, the one it joined on goes",
  sender:
    "an invitation is its sender's: `invites.user_id` names the account a passkey link is for, so a member's invitations are found by `created_by`",
  ceiling: "a count over every account and open invitation, for the ceiling on members",
  letters:
    "messages the queue gave up on (decision 1082), kept and sent again whoever's they are: an admin is told their number by kind, and each goes to the queue as it was, for its own person",
  over: "the schedule's sweep of what is over by its own dates, whoever's it was: it reads nothing and hands nothing out",
  asked: "what a member asked of the admin, read through the admin's own door",
  held: "whether any library still holds a kept X post: it answers about posts, and names no member",
} as const;

const EXCEPTIONS: Record<string, keyof typeof REASONS> = {
  "again.ts: DELETE FROM dead_letters WHERE id = ? #24f56d00": "letters",
  "again.ts: SELECT id, message FROM dead_letters d WHERE again_at IS NOT NULL AND again_at <= ? AND ${ #7a870d5c":
    "letters",
  "again.ts: SELECT kind, COUNT(*) AS count, SUM(again_at IS NULL) AS stuck, MIN(created_at) AS oldest, #2b68820d":
    "letters",
  "again.ts: (SELECT COUNT(*) FROM dead_letters WHERE kind = ?) #bec7d465": "letters",
  "again.ts: (SELECT COUNT(*) FROM dead_letters WHERE kind = ? AND again_at IS NULL) #46a8d527":
    "letters",
  "again.ts: DELETE FROM dead_letters WHERE kind = ? AND again_at IS NULL #1f56583b": "letters",
  "again.ts: SELECT id, message FROM dead_letters d WHERE kind = ? AND (d.user_id IS NULL OR ${accountO #b4ffffbd":
    "letters",
  // Accounts whose vectors a restore asks to be made again: each is then counted by its own id.
  "reembed.ts: SELECT user_id FROM reembeds WHERE model = '' AND finished_at IS NULL LIMIT 100 #6ac3af16":
    "everyone",
  // What members asked the admin about their data (decision 966): counted for the portal, and
  // found by its id for the answer, which is then written with its member's id.
  "data-requests.ts: SELECT COUNT(*) AS waiting, COALESCE(SUM(due_at <= ?), 0) AS overdue FROM data_requests WH #9ad3dfe6":
    "asked",
  "data-requests.ts: SELECT user_id FROM data_requests WHERE id = ? AND answered_at IS NULL #74763f7e":
    "asked",
  "data-requests.ts: EXISTS (SELECT 1 FROM data_requests WHERE id = ? AND answered_at IS NULL) #4c34c9e7":
    "asked",
  "account-email.ts: DELETE FROM email_confirmations WHERE created_at <= ? #942a12ce": "secret",
  "account-removal.ts: DELETE FROM invites WHERE created_by = ?1 AND used_at IS NULL AND EXISTS (SELECT 1 FROM us #35d58080":
    "removal",
  "auth.ts: INSERT INTO users (id, name, invite_id, email, email_verified_at, invites_granted, monthly #04b6de4c":
    "secret",
  "auth.ts: UPDATE users SET email = NULL, updated_at = ?2 WHERE email_verified_at IS NULL AND email = #0e937d0d":
    "secret",
  "invites.ts: DELETE FROM invites WHERE used_at IS NULL AND (expires_at <= ?1 OR revoked_at <= ?1) #9c8d7f7c":
    "secret",
  // A page shared with the admin, once its member stopped the share or its thirty days are over.
  "reports.ts: DELETE FROM reports WHERE ended_at IS NOT NULL OR expires_at <= ? #a0d9f567": "over",
  // A link back into an account, a day after it was made: swept by its age, whoever it was for.
  "recovery.ts: DELETE FROM invites WHERE recovery = 1 AND created_at <= ? #86baf02d": "secret",
  "invites.ts: (SELECT COUNT(*) FROM invites WHERE created_by = ? AND from_supply = 1 AND user_id IS NULL #fa77acdd":
    "sender",
  "invites.ts: (SELECT COUNT(*) FROM invites WHERE created_by = ? AND from_supply = 1 AND user_id IS NULL #4ae4bf24":
    "sender",
  "invites.ts: SELECT COUNT(*) AS n FROM invites WHERE created_by = ? AND from_supply = 1 AND user_id IS  #2712f82c":
    "sender",
  "invites.ts: NOT EXISTS (SELECT 1 FROM invites WHERE created_by = ? AND email = ? AND ${OPEN_INVITE} AN #969d7a57":
    "sender",
  "invites.ts: UPDATE invites SET sent_at = ? WHERE id = ? #9dcd7918": "parent",
  "invites.ts: SELECT id, email, created_at, expires_at, used_at, revoked_at FROM invites WHERE created_b #3356a2c9":
    "sender",
  "invites.ts: SELECT u.invites_granted AS granted, (SELECT COUNT(*) FROM invites WHERE created_by = ? AN #6baff35d":
    "sender",
  "invites.ts: DELETE FROM invites WHERE id = ? AND created_by = ? AND used_at IS NULL #d6a3336c":
    "sender",
  "invites.ts: UPDATE invites SET revoked_at = ? WHERE id = ? AND created_by = ? AND from_supply = 1 AND  #a53a982b":
    "sender",
  "invites.ts: SELECT used_at FROM invites WHERE id = ? AND created_by = ? AND from_supply = 1 #8a888b10":
    "sender",
  "invites.ts: (SELECT json_object('left', MAX(0, u.invites_granted - (SELECT COUNT(*) FROM invites WHERE #00f177b6":
    "admin",
  "invites.ts: UPDATE users SET invites_granted = (SELECT COUNT(*) FROM invites WHERE created_by = ? AND  #31c0479f":
    "admin",
  "limits.ts: (SELECT COUNT(*) FROM users WHERE removal_at IS NULL) + (SELECT COUNT(*) FROM invites WHER #631624cb":
    "ceiling",
  "limits.ts: NOT EXISTS (SELECT 1 FROM users WHERE email = ? AND email_verified_at IS NOT NULL) AND NOT #c5d708ec":
    "ceiling",
  "invite-requests.ts: SELECT r.id, r.email, r.words, r.created_at, EXISTS (SELECT 1 FROM users u WHERE u.email = #8bd18e93":
    "admin",
  "invite-requests.ts: DELETE FROM invite_requests WHERE id = ? AND EXISTS (SELECT 1 FROM invites WHERE id = ?) #9a47f3e3":
    "admin",
  "account-removal.ts: UPDATE invites SET created_by = NULL WHERE created_by = ? #86d04b51":
    "removal",
  "account-removal.ts: DELETE FROM invites WHERE used_by = ?1 AND NOT EXISTS (SELECT 1 FROM users WHERE id = ?1) #83a74824":
    "removal",
  "admin-service.ts: SELECT (SELECT COUNT(*) FROM users WHERE removal_at IS NULL) AS members, (SELECT COUNT(*)  #6cc2cc23":
    "admin",
  "admin.ts: SELECT i.id, i.note, i.email, i.sent_at, i.created_at, i.expires_at, i.used_at, i.revoked_ #25ebfeff":
    "admin",
  "admin.ts: SELECT i.id, i.note, i.email, i.sent_at, i.created_at, i.expires_at, i.used_at, i.revoked_ #bda5789c":
    "admin",
  "admin.ts: SELECT i.id, i.note, i.email, i.sent_at, i.created_at, i.expires_at, i.used_at, i.revoked_ #38d4eb7b":
    "admin",
  "admin.ts: EXISTS (SELECT 1 FROM invites WHERE id = ? AND recovery = 0 AND used_at IS NULL AND revoke #960f3d7d":
    "admin",
  "admin.ts: UPDATE invites SET revoked_at = ? WHERE id = ? AND recovery = 0 AND used_at IS NULL AND re #76338d80":
    "admin",
  "assistant-service.ts: DELETE FROM assistant_sign_ins WHERE expires_at < ? #081fdcbf": "secret",
  "assistant-service.ts: UPDATE assistant_sign_ins SET used_at = ? WHERE ticket_hash = ? AND used_at IS NULL #a7f3e499":
    "secret",
  "auth.ts: DELETE FROM auth_challenges WHERE id = ? AND purpose = ? RETURNING challenge, invite_id, u #e1a1bb15":
    "secret",
  "auth.ts: DELETE FROM sessions WHERE expires_at < ? #fc70a649": "secret",
  "auth.ts: DELETE FROM auth_challenges WHERE expires_at < ? #3ab560f9": "secret",
  "auth.ts: DELETE FROM sign_in_flows WHERE expires_at < ? #1e0e7257": "secret",
  "google-sign-in.ts: DELETE FROM sign_in_flows WHERE expires_at < ? #1e0e7257": "secret",
  "google-sign-in.ts: DELETE FROM sign_in_flows WHERE state_hash = ? RETURNING * #fd8207a2":
    "secret",
  "auth.ts: UPDATE invites SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL AND revoked_a #84bddd9f":
    "secret",
  "auth.ts: UPDATE invites SET used_at = NULL, used_by = NULL WHERE id = ? AND used_at = ? AND used_by #2b581ed0":
    "secret",
  "auth.ts: UPDATE credentials SET counter = ?, last_used_at = ? WHERE id = ? #cddfe2d0": "secret",
  "auth.ts: DELETE FROM sessions WHERE token_hash = ? #86e3fd40": "secret",
  "auth.ts: DELETE FROM sessions WHERE token_hash = ? AND client = 'web' #756f01c9": "secret",
  "bench-service.ts: DELETE FROM bench_sign_ins WHERE expires_at < ? #70eff7dd": "secret",
  "bench-service.ts: UPDATE bench_sign_ins SET used_at = ? WHERE ticket_hash = ? AND state_hash = ? AND expires #1aa003cd":
    "secret",
  "cards.ts: EXISTS (SELECT 1 FROM acquisitions WHERE id = ? AND state = 'withdrawn' AND updated_at = ? #024db7d0":
    "part",
  "cards.ts: EXISTS (SELECT 1 FROM cards WHERE id = ? AND data = ?) #12500275": "part",
  "cards.ts: SELECT DISTINCT user_id FROM activities WHERE card_id IS NULL AND role = 'librarian' AND o #5d69fe81":
    "everyone",
  "collections.ts: INSERT INTO collection_items (id, user_id, collection_id, item_id, created_at, updated_at) #ff2723d2":
    "parent",
  "collections.ts: EXISTS (SELECT 1 FROM collection_items WHERE id = ?) #9ca0b634": "part",
  "encyclopedia/actions.ts: SELECT MAX(revision) AS n FROM page_revisions WHERE page_id = ? #35f4d11d":
    "parent",
  "encyclopedia/actions.ts: EXISTS (SELECT 1 FROM page_links WHERE id = ? AND deleted_at IS NULL AND (source_page_id = #4654a368":
    "part",
  "encyclopedia/actions.ts: EXISTS (SELECT 1 FROM page_links WHERE id = ? AND source_page_id = ? AND target_page_id =  #ab4d62be":
    "part",
  "encyclopedia/compile.ts: EXISTS (SELECT 1 FROM pages WHERE id = ?) #b29ba3bf": "part",
  "encyclopedia/compile.ts: SELECT (SELECT data FROM renditions r WHERE r.item_id = ? AND r.kind = 'key_points' AND r. #d6003c9b":
    "parent",
  "encyclopedia/pages.ts: (EXISTS (SELECT 1 FROM page_citations c0 WHERE c0.page_id = ${alias}.id AND c0.revision =  #f9f83346":
    "part",
  "encyclopedia/pending.ts: EXISTS (SELECT 1 FROM pages WHERE id = ?) #b29ba3bf": "part",
  "encyclopedia/sources.ts: SELECT p.user_id, p.item_id FROM pages p INDEXED BY pages_unwritten JOIN items i ON i.id = #b8f829fd":
    "everyone",
  "review.ts: (SELECT group_concat(t.name, char(31)) FROM item_topics it JOIN topics t ON t.id = it.topi #9cdeb1f8":
    "part",
  "enrichment.ts: SELECT r.user_id, r.item_id, r.generator FROM renditions r JOIN items i ON i.id = r.item_i #d9603980":
    "everyone",
  "enrichment.ts: UPDATE renditions SET updated_at = ?, generator = ? WHERE item_id = ? AND kind = 'summary' #44725dcf":
    "everyone",
  "enrichment.ts: SELECT generator FROM renditions WHERE item_id = ? AND kind = 'summary' #c671e119":
    "everyone",
  "enrichment.ts: SELECT COUNT(*) AS n FROM renditions r JOIN items i ON i.id = r.item_id WHERE r.kind = 'su #10330ae5":
    "everyone",
  "app-sign-in.ts: DELETE FROM extension_sign_ins WHERE expires_at < ? #2dccc152": "secret",
  "app-sign-in.ts: DELETE FROM extension_sign_ins WHERE code_hash = ? RETURNING user_id, origin, expires_at #b0385820":
    "secret",
  "app-sign-in.ts: DELETE FROM sessions WHERE token_hash = ? AND client = 'app' #58c41a72":
    "secret",
  "extension-sign-in.ts: DELETE FROM extension_sign_ins WHERE expires_at < ? #2dccc152": "secret",
  "extension-sign-in.ts: DELETE FROM extension_sign_ins WHERE code_hash = ? RETURNING user_id, origin, expires_at #b0385820":
    "secret",
  "extension-sign-in.ts: DELETE FROM sessions WHERE token_hash = ? AND client = 'extension' #5852307c":
    "secret",
  "periodicals.ts: SELECT e.id, e.source_id, e.url, e.title, e.author, e.published_at, e.summary, e.state, e. #88e61996":
    "built",
  'periodicals.ts: SELECT e.id FROM entries e WHERE ${conditions.join(" AND ")} #72d8897f': "built",
  "periodicals.ts: INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at) SELECT user_id, ' #6b5968ec":
    "built",
  "periodicals.ts: UPDATE entries SET read_at = ?, updated_at = ? WHERE id IN (SELECT id FROM entries WHERE s #e618d18e":
    "parent",
  "periodicals.ts: SELECT id, key, content_hash, state, deleted_at FROM entries WHERE source_id = ? AND key I #49da953e":
    "parent",
  'periodicals.ts: SELECT id, user_id FROM sources WHERE deleted_at IS NULL AND ${accountOpenSql("sources.use #4c7baf9d':
    "everyone",
  "periodicals.ts: UPDATE sources SET next_check_at = ? WHERE id IN (SELECT value FROM json_each(?)) #cf444031":
    "everyone",
  "periodicals.ts: SELECT id FROM entries WHERE state IN ('unread', 'read') AND expires_at <= ? AND deleted_a #91598972":
    "everyone",
  "periodicals.ts: INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at) SELECT user_id, ' #b8f076de":
    "everyone",
  "periodicals.ts: DELETE FROM entry_contents WHERE entry_id IN (SELECT id FROM entries WHERE state IN ('unre #1d4f4c8b":
    "everyone",
  "periodicals.ts: UPDATE entries SET state = 'expired', content = NULL, updated_at = ? WHERE id IN (SELECT i #3fa25a02":
    "everyone",
  "publicist.ts: (${alias}.deleted_at IS NULL AND ${alias}.not_for_publication = 0 AND ${alias}.do_not_proc #097a5237":
    "part",
  "publicist.ts: p.id, p.angle, p.why_now, p.format, p.topic, p.claims, p.support, p.state, p.verdicts, p.c #dccf7c66":
    "part",
  "publicist.ts: SELECT user_id, id, checks FROM pitches WHERE state = 'checking' AND deleted_at IS NULL AN #203a51ca":
    "everyone",
  "push.ts: DELETE FROM push_devices WHERE id = ? #78ab3378": "parent",
  "push.ts: UPDATE push_devices SET last_push_at = ? WHERE id = ? #d2fa8729": "parent",
  // A browser's push address is known only to that browser and its push service.
  "push.ts: SELECT * FROM push_devices WHERE endpoint = ? #341f0dc3": "secret",
  "reembed.ts: SELECT model, SUM(done) AS done, SUM(total) AS total, MIN(started_at) AS started, SUM(fini #1c4a27db":
    "everyone",
  "reembed.ts: SELECT user_id, model, updated_at FROM reembeds WHERE finished_at IS NULL AND COALESCE(upd #93addfdd":
    "everyone",
  // When an entry is due, asked of a row the statement around it reads for its member.
  'retention.ts: ${without("acquisitions", "entry_id")} AND EXISTS (SELECT 1 FROM sources s WHERE s.id = t. #e569c8a2':
    "part",
  // Which posts some library holds, whoever's: the kept copies are everyone's.
  "retention.ts: SELECT DISTINCT url FROM items WHERE url LIKE '%/status/%' #176226c5": "held",
  'search.ts: SELECT i.title, i.url FROM items i WHERE ${conditions.join(" AND ")} #cd348152':
    "built",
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
      "db.prepare(`UPDATE entries SET a = 1 WHERE id IN (\u0024{due}) AND \u0024{other(`x`)}`)",
    ].join("\n");
    const texts = literals(sample).map((l) => filled(l.text, constants(sample)));
    expect(texts).toContain(
      "UPDATE entries SET a = 1 WHERE id IN (SELECT id FROM entries WHERE x = 1) AND \u0024{other(`x`)}",
    );
    expect(texts.some((t) => t.includes("SELECT * FROM items"))).toBe(false);
  });

  it("tells a comparison from a mention", () => {
    expect(comparesPerson("SELECT id FROM items WHERE user_id = ?")).toBe(true);
    expect(comparesPerson("SELECT 1 FROM items i JOIN notes n ON n.user_id = i.user_id")).toBe(
      true,
    );
    expect(comparesPerson("DELETE FROM items WHERE i.user_id IN (SELECT value FROM x)")).toBe(true);
    expect(comparesPerson("SELECT user_id FROM items WHERE id = ?")).toBe(false);
    expect(comparesPerson("SELECT DISTINCT user_id AS id FROM entries WHERE state = 'x'")).toBe(
      false,
    );
    // What an update sets is written, not compared.
    expect(comparesPerson("UPDATE items SET user_id = ? WHERE id = ?")).toBe(false);
    expect(comparesPerson("UPDATE items SET title = ? WHERE user_id = ? AND id = ?")).toBe(true);
    expect(
      comparesPerson(
        "INSERT INTO push_devices (id) VALUES (?) ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id",
      ),
    ).toBe(false);
    expect(
      comparesPerson(
        "UPDATE items SET title = (SELECT name FROM topics t WHERE t.user_id = ?) WHERE id = ?",
      ),
    ).toBe(false);
    expect(
      comparesPerson(
        "UPDATE items SET title = ? WHERE id IN (SELECT item_id FROM notes WHERE user_id = ?)",
      ),
    ).toBe(true);
    expect(
      comparesPerson("UPDATE items SET title = ? WHERE user_id = ? RETURNING user_id = ?"),
    ).toBe(true);
  });

  it("every statement on a personal table compares the person, or is listed with its reason", () => {
    const found = unfiltered();
    expect(found.filter((statement) => !(statement in EXCEPTIONS))).toEqual([]);
    // An exception whose statement is gone or changed is removed, so the list stays true.
    expect(Object.keys(EXCEPTIONS).filter((statement) => !found.includes(statement))).toEqual([]);
  });
});
