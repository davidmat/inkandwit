/**
 * Alice's library for the isolation tests (milestone 19, issue #55): one of everything, with a
 * word found nowhere else, the canary, in every text. `everythingOf` reads all a person owns, so a
 * test can show that nothing of Alice's changed and nothing of hers reached Bob.
 */
import { env } from "cloudflare:test";
import { newId } from "../src/util";
import { call, drainQueue, queued, settleBackground } from "./helpers";

export const CANARY = "zyxquartzcanary";

export const PAGE = `<!doctype html><html lang="en"><head><title>${CANARY} on keeping things</title></head><body>
<article><h1>${CANARY} on keeping things</h1>
${Array.from({ length: 6 }, (_, i) => `<p>Paragraph ${i} of a private article about ${CANARY}, long enough to pass the quality check of the extractor.</p>`).join("\n")}
</article></body></html>`;

/** What Alice owns: the id that stands in for each parameter, by the route it is in. */
export interface Library {
  item: string;
  highlight: string;
  note: string;
  collection: string;
  link: string;
  topic: string;
  page: string;
  comment: string;
  source: string;
  entry: string;
  activity: string;
  card: string;
  chat: string;
  acquisition: string;
  memory: string;
  pitch: string;
  draft: string;
  device: string;
  invite: string;
  passkey: string;
  /** A connected Chrome extension's id: the start of its session's hash (#240). */
  extension: string;
  /** A connected assistant (decision 1493). */
  assistant: string;
}

/**
 * The address `seed` gives Alice's account. Each test file seeds an Alice of its own, and an
 * address belongs to one account, so it is made from an id of this library, which Bob must be
 * shown no more than the canary. Not from her own id: an invitation she sent outlives her
 * account, with the address it went to. And not the canary: an address is the account's, which
 * the admin sees, and the canary stands for what is in the library.
 */
export const addressOf = (library: Library, who = "alice") =>
  `${who}-${library.invite.toLowerCase()}@example.test`;

const db = env.DB;

async function insert(table: string, row: Record<string, unknown>): Promise<void> {
  const columns = Object.keys(row);
  await db
    .prepare(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    )
    .bind(...Object.values(row))
    .run();
}

/** One of everything, with the canary in every text. */
export async function seed(alice: { id: string; cookie: string }): Promise<Library> {
  const at = Date.now();
  const own = { user_id: alice.id, created_at: at, updated_at: at };
  queued.length = 0;
  const saved = await call("/items", {
    method: "POST",
    cookie: alice.cookie,
    body: JSON.stringify({ url: `https://example.com/${CANARY}`, html: PAGE }),
  });
  const { id: item } = (await saved.json()) as { id: string };
  await drainQueue();
  await settleBackground();

  const library: Library = {
    item,
    highlight: newId(),
    note: newId(),
    collection: newId(),
    link: newId(),
    topic: newId(),
    page: newId(),
    comment: newId(),
    source: newId(),
    entry: newId(),
    activity: newId(),
    card: newId(),
    chat: newId(),
    acquisition: newId(),
    memory: newId(),
    pitch: newId(),
    draft: newId(),
    device: newId(),
    invite: newId(),
    passkey: `passkey-${newId()}`,
    extension: crypto.randomUUID().replaceAll("-", "").slice(0, 16),
    assistant: crypto.randomUUID(),
  };
  const relation = newId();
  await insert("highlights", {
    id: library.highlight,
    item_id: item,
    quote: `${CANARY} quote`,
    prefix: "",
    suffix: "",
    ...own,
  });
  await insert("notes", {
    id: library.note,
    item_id: item,
    target_type: "highlight",
    target_id: library.highlight,
    body: `${CANARY} note`,
    ...own,
  });
  await insert("collections", {
    id: library.collection,
    name: `${CANARY} shelf`,
    used_at: at,
    ...own,
  });
  await insert("collection_items", {
    id: newId(),
    collection_id: library.collection,
    item_id: item,
    ...own,
  });
  await insert("topics", { id: library.topic, name: `${CANARY} topic`, ...own });
  await insert("item_topics", { id: newId(), item_id: item, topic_id: library.topic, ...own });
  await insert("relation_types", {
    id: relation,
    key: `${CANARY}-relation`,
    name: `${CANARY} relation`,
    definition: `${CANARY} definition`,
    added_by: "librarian",
    ...own,
  });
  await insert("links", {
    id: library.link,
    source_type: "highlight",
    source_id: library.highlight,
    target_type: "item",
    target_id: item,
    relation_type_id: relation,
    explanation: `${CANARY} explanation`,
    evidence: JSON.stringify({ source: `${CANARY} quote`, target: `${CANARY} on keeping things` }),
    confidence: 0.9,
    decided_by: "decision",
    ...own,
  });
  await insert("pages", {
    id: library.page,
    kind: "concept",
    title: `${CANARY} page`,
    summary: `${CANARY} summary`,
    body: `${CANARY} body [item:${item}]`,
    revision: 1,
    ...own,
  });
  await insert("page_comments", {
    id: library.comment,
    page_id: library.page,
    kind: "question",
    body: `${CANARY} comment`,
    author: "owner",
    state: "open",
    ...own,
  });
  await insert("sources", {
    folder: "Alice's folder",
    id: library.source,
    kind: "rss",
    address: `https://example.com/${CANARY}.xml`,
    title: `${CANARY} feed`,
    status: "ok",
    next_check_at: at + 86_400_000,
    ...own,
  });
  await insert("entries", {
    id: library.entry,
    source_id: library.source,
    key: `${CANARY}-1`,
    url: `https://example.com/${CANARY}/entry`,
    title: `${CANARY} entry`,
    sort_at: at,
    expires_at: at + 86_400_000,
    ...own,
  });
  await insert("entry_contents", {
    entry_id: library.entry,
    user_id: alice.id,
    origin: "feed",
    blocks: JSON.stringify([{ type: "paragraph", content: [{ text: `${CANARY} entry text` }] }]),
    words: 3,
    created_at: at,
  });
  await insert("activities", {
    id: library.activity,
    role: "librarian",
    action: "tag",
    target_type: "item",
    target_id: item,
    summary: `${CANARY} activity`,
    reason: `${CANARY} reason`,
    undo: JSON.stringify([]),
    ...own,
  });
  await insert("cards", {
    id: library.card,
    kind: "insight",
    body: `${CANARY} card`,
    fades_at: at + 86_400_000,
    ...own,
  });
  await insert("chat_messages", {
    id: library.chat,
    author: "librarian",
    body: `${CANARY} answer`,
    status: "done",
    ...own,
  });
  await insert("acquisitions", {
    id: library.acquisition,
    url: `https://example.com/${CANARY}/suggested`,
    title: `${CANARY} suggestion`,
    reason: `${CANARY} reason`,
    origin: "web_search",
    state: "pending",
    ...own,
  });
  await insert("owner_memories", {
    id: library.memory,
    kind: "fact",
    body: `${CANARY} memory`,
    state: "current",
    source_type: "owner",
    ...own,
  });
  await insert("pitches", {
    id: library.pitch,
    run_id: newId(),
    angle: `${CANARY} angle`,
    why_now: `${CANARY} why`,
    format: "article",
    topic: `${CANARY} topic`,
    claims: "[]",
    support: "[]",
    state: "ready",
    checks: "{}",
    ...own,
  });
  await insert("drafts", {
    id: library.draft,
    pitch_id: library.pitch,
    format: "article",
    topic: `${CANARY} topic`,
    title: `${CANARY} draft`,
    body: `${CANARY} draft body`,
    ...own,
  });
  await insert("push_devices", {
    id: library.device,
    user_id: alice.id,
    // Unique across accounts in the table, and each test file seeds an Alice of its own.
    endpoint: `https://push.example.com/${CANARY}/${alice.id}`,
    p256dh: "key",
    auth: "auth",
    time_zone: "Europe/Brussels",
    name: `${CANARY} phone`,
    created_at: at,
  });
  // Two, so that taking one away would leave her a way in: only its being hers stops Bob.
  for (const id of [library.passkey, `second-${library.passkey}`])
    await insert("credentials", {
      id,
      user_id: alice.id,
      public_key: "key",
      counter: 0,
      transports: "[]",
      device_type: "singleDevice",
      backed_up: 0,
      created_at: at,
    });
  await insert("sessions", {
    token_hash: `${library.extension}${"0".repeat(48)}`,
    user_id: alice.id,
    created_at: at,
    expires_at: at + 86_400_000,
    client: "extension",
  });
  await insert("assistant_connections", {
    id: library.assistant,
    user_id: alice.id,
    client_name: `${CANARY} assistant`,
    connected_at: at,
    last_used_at: at,
  });
  await insert("memberships", {
    user_id: alice.id,
    settings: JSON.stringify({ interests: [`${CANARY} interest`] }),
    notes: `${CANARY} notes to the Librarian`,
    created_at: at,
    updated_at: at,
  });
  // The rest of what a library holds, which no route names by id but lists and runs read.
  const tag = newId();
  const oldPage = newId();
  await insert("tags", { id: tag, name: `${CANARY} tag`, ...own });
  await insert("item_tags", { id: newId(), item_id: item, tag_id: tag, ...own });
  await insert("interests", {
    id: newId(),
    kind: "topic",
    key: `${CANARY} interest`,
    learned: 0.5,
    correction: 0,
    ...own,
  });
  await insert("bulletin_entries", {
    id: newId(),
    kind: "insight",
    body: `${CANARY} bulletin`,
    refs: "[]",
    reply: null,
    ...own,
  });
  await insert("concept_pages", {
    id: oldPage,
    title: `${CANARY} concept`,
    description: `${CANARY} description`,
    body: `${CANARY} concept body`,
    version: 1,
    generated_at: at,
    ...own,
  });
  await insert("concept_page_versions", {
    id: newId(),
    user_id: alice.id,
    concept_page_id: oldPage,
    version: 1,
    body: `${CANARY} concept version`,
    created_at: at,
  });
  await insert("page_revisions", {
    id: newId(),
    user_id: alice.id,
    page_id: library.page,
    revision: 1,
    title: `${CANARY} page`,
    summary: `${CANARY} summary`,
    body: `${CANARY} revision`,
    cause: "compile",
    activity_id: null,
    created_at: at,
  });
  await insert("page_comment_messages", {
    id: newId(),
    user_id: alice.id,
    comment_id: library.comment,
    author: "owner",
    body: `${CANARY} message`,
    revision: 1,
    created_at: at,
  });
  await insert("page_kinds", {
    id: newId(),
    key: `${CANARY}-kind`,
    name: `${CANARY} kind`,
    definition: `${CANARY} kind definition`,
    added_by: "librarian",
    status: "active",
    ...own,
  });
  // Enrichment left a mark for the next compile run: put the canary in its reason.
  await db
    .prepare("UPDATE encyclopedia_pending SET reason = ? WHERE user_id = ?")
    .bind(`${CANARY} pending`, alice.id)
    .run();
  await insert("events", {
    id: newId(),
    user_id: alice.id,
    kind: "open",
    target_type: "item",
    target_id: item,
    data: JSON.stringify({ note: CANARY }),
    created_at: at,
  });
  // The summary the model stand-in wrote says nothing of Alice's: put the canary in it.
  await db
    .prepare("UPDATE renditions SET data = ? WHERE user_id = ? AND kind = 'summary'")
    .bind(JSON.stringify(`${CANARY} summary`), alice.id)
    .run();
  // She shared her page with the admin, with her words about what is wrong with it.
  const shared = await call(`/items/${item}/report`, {
    method: "POST",
    cookie: alice.cookie,
    body: JSON.stringify({ note: `${CANARY} is cut off after the first paragraph` }),
  });
  if (shared.status !== 200) throw new Error(`the seed could not share the page: ${shared.status}`);
  // What she asked about her data, and the answer.
  await insert("data_requests", {
    id: newId(),
    user_id: alice.id,
    kind: "correction",
    words: `${CANARY} is spelled wrong`,
    created_at: at,
    due_at: at + 1,
    answer: `${CANARY} is corrected`,
    answered_at: at,
  });
  // Her address, one waiting to be confirmed, and an invitation she sent.
  await db
    .prepare("UPDATE users SET email = ?, email_verified_at = ?, invites_granted = 3 WHERE id = ?")
    .bind(addressOf(library), at, alice.id)
    .run();
  await insert("email_confirmations", {
    id: newId(),
    user_id: alice.id,
    email: addressOf(library, "pending"),
    token_hash: newId(),
    created_at: at,
    expires_at: at + 3600_000,
  });
  await insert("invites", {
    id: library.invite,
    token_hash: newId(),
    email: addressOf(library, "friend"),
    from_supply: 1,
    created_by: alice.id,
    created_at: at,
    expires_at: at + 86_400_000,
  });
  return library;
}

/** Every table that holds rows of one person. */
async function personalTables(): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT m.name AS name FROM sqlite_master m JOIN pragma_table_info(m.name) c
       WHERE m.type = 'table' AND c.name = 'user_id' AND m.name NOT LIKE 'search_index%' ORDER BY m.name`,
    )
    .all<{ name: string }>();
  return results.map((r) => r.name);
}

/** Everything one person owns, as text. */
export async function everythingOf(userId: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const table of await personalTables()) {
    const { results } = await db
      .prepare(`SELECT * FROM ${table} WHERE user_id = ? ORDER BY rowid`)
      .bind(userId)
      .all();
    out[table] = JSON.stringify(results, (_key, value) =>
      value instanceof ArrayBuffer || ArrayBuffer.isView(value) ? "<bytes>" : value,
    );
  }
  const index = await db
    .prepare("SELECT title, body, kind, target_id FROM search_index WHERE user_id = ?")
    .bind(userId)
    .all();
  out.search_index = JSON.stringify(index.results);
  return out;
}
