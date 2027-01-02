/**
 * Decision 1853 (#1041): migration 0083 writes again the explanations that call a text by a letter
 * of the prompt's, and leaves every other one as it was.
 */
import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, expect, it } from "vitest";

const db = () => env.LINKS_MIGRATION_DB;
const EXPLANATIONS: Record<string, [string, string]> = {
  both: [
    "A states a master gives 40 copies, and B0 independently backs this.",
    "The highlight states a master gives 40 copies, and the other text independently backs this.",
  ],
  passage: [
    "Passage A's claim rests on passage A and on passage B1.",
    "The highlight's claim rests on the highlight and on the other text.",
  ],
  first: ["B3 disputes what A says.", "The other text disputes what the highlight says."],
  pair: ["Both A and B0 warn of copies.", "Both the highlight and the other text warn of copies."],
  named: [
    "The passage A says what is said in the passage B0 and the item B1.",
    "The highlight says what is said in the other text and the other text.",
  ],
  end: ["The highlight B2 disputes passage A.", "The other text disputes the highlight."],
  acronym: [
    "A states that AI is used, as B0 does.",
    "The highlight states that AI is used, as the other text does.",
  ],
  word: ["A cites passage Alpha, as B0 does.", "A cites passage Alpha, as B0 does."],
  context: [
    "A states a limit, and in this context B1 is stronger.",
    "A states a limit, and in this context B1 is stronger.",
  ],
  homepage: ["A says what the homepage B0 says.", "A says what the homepage B0 says."],
  brackets: [
    "The other text (passage B0) backs the highlight (passage A says 40).",
    "The other text (the other text) backs the highlight (the highlight says 40).",
  ],
  article: ["A later study contradicts B0.", "A later study contradicts B0."],
  articlePassage: [
    "A later study in passage B0 contradicts passage A.",
    "A later study in passage B0 contradicts passage A.",
  ],
  second: [
    "A states a limit, as B0 does. A later study agrees.",
    "A states a limit, as B0 does. A later study agrees.",
  ],
  vitamin: ["B2 is taken with vitamin A in both.", "B2 is taken with vitamin A in both."],
  longer: ["A describes the vitamin B12.", "A describes the vitamin B12."],
  visaLabel: ["A describes the B2 visa.", "A describes the B2 visa."],
  plain: ["A later study finds the same.", "A later study finds the same."],
  visa: ["Both explain the B2 visa.", "Both explain the B2 visa."],
};

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name.endsWith("_link_names.sql"));
  expect(at).toBeGreaterThan(0);
  await applyD1Migrations(db(), migrations.slice(0, at));
  await db().batch([
    db().prepare(
      "INSERT INTO invites (id, token_hash, created_at, expires_at) VALUES ('inv', 'hash', 1, 2)",
    ),
    db().prepare(
      "INSERT INTO users (id, name, invite_id, created_at, updated_at) VALUES ('u1', 'Owner', 'inv', 1, 1)",
    ),
    ...Object.entries(EXPLANATIONS).map(([id, [before]]) =>
      db()
        .prepare(
          `INSERT INTO links (id, user_id, source_type, source_id, target_type, target_id, relation_type_id,
             explanation, evidence, confidence, decided_by, created_at, updated_at)
           VALUES (?, 'u1', 'highlight', 'h1', 'item', ?, 'rel-supports', ?, '{}', 0.9, 'decision', 1, 1)`,
        )
        .bind(id, `item-${id}`, before),
    ),
  ]);
  await applyD1Migrations(db(), migrations.slice(at, at + 1));
});

it("names the texts in words, and tells the clients which links changed", async () => {
  const { results } = await db()
    .prepare("SELECT id, explanation FROM links")
    .all<{ id: string; explanation: string }>();
  expect(Object.fromEntries(results.map((r) => [r.id, r.explanation]))).toEqual(
    Object.fromEntries(Object.entries(EXPLANATIONS).map(([id, [, after]]) => [id, after])),
  );
  const { results: changes } = await db()
    .prepare("SELECT entity_id, fields FROM changes WHERE entity = 'link' ORDER BY entity_id")
    .all<{ entity_id: string; fields: string }>();
  expect(changes.map((c) => c.entity_id)).toEqual([
    "acronym",
    "both",
    "brackets",
    "end",
    "first",
    "named",
    "pair",
    "passage",
  ]);
  expect(JSON.parse(changes.find((c) => c.entity_id === "both")?.fields ?? "{}").explanation).toBe(
    EXPLANATIONS.both?.[1],
  );
});

it("says what a contradiction is", async () => {
  const row = await db()
    .prepare("SELECT definition FROM relation_types WHERE id = 'rel-contradicts'")
    .first<{ definition: string }>();
  expect(row?.definition).toContain("cannot both be true");
});
