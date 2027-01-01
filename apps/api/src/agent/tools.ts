/**
 * The Librarian's tools, as a Pi extension (decision 36). Read tools use the same data access as
 * the API; every tool that changes the library goes through `LibrarianActions`, which writes the
 * activity record with the reason the model gave. No tool deletes anything permanently: there is
 * no such operation to call (a test checks this module and the actions it uses).
 */

import type { ToolRegistration } from "@earendil-works/pi-durable";
import { arr, int, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { describedText } from "@library/reader/text";
import { modelsFor } from "../ai";
import { itemEnrichment } from "../enrichment";
import { Highlights } from "../highlights";
import { type ActionResult, LibrarianActions } from "../librarian";
import { Library } from "../library";
import { upNext } from "../review";
import { search } from "../search";
import { acted, reasonField, text } from "./output";
import type { RunNotes } from "./run-notes";
import type { AgentTaskKind } from "./runtime";
import { sameAddress, suggestTools } from "./suggest";

/** What a tool call needs from the object running it. */
export interface ToolHost {
  env(): Env;
  userId(): string;
  /** The run a conversation belongs to. */
  run(conversation: string): {
    id: string;
    kind: AgentTaskKind | "insights";
    highlightId: string | null;
    commentId?: string | null;
    /** For a Chat run: the answer it writes. */
    chatMessageId?: string | null;
  } | null;
  /** What each run has done that its tools limit, kept across evictions (issue #257). */
  notes: RunNotes;
}

export function librarianTools(host: ToolHost): ToolRegistration[] {
  const db = () => host.env().DB;
  const actions = (conversation: unknown) =>
    new LibrarianActions(db(), host.userId(), host.run(String(conversation))?.id ?? null);

  const SearchArgs = obj({
    query: str({ description: "Words or a question", minLength: 1, maxLength: 300 }),
    limit: opt(int({ minimum: 1, maximum: 20 })),
  });
  const searchLibrary: ToolRegistration<typeof SearchArgs> = {
    name: "search_library",
    description:
      "Search the owner's library (items, highlights, notes, transcripts, Encyclopedia pages) by keyword and meaning.",
    parameters: SearchArgs,
    replay: "safe",
    async execute({ query, limit }) {
      const env = host.env();
      const response = await search(
        env.DB,
        env.VECTORS,
        await modelsFor(env, host.userId()),
        host.userId(),
        query,
        {},
        limit ?? 8,
      );
      const withheld = await doNotProcess(
        env.DB,
        host.userId(),
        response.results.map((r) => r.itemId).filter((id): id is string => !!id),
      );
      return text(
        response.results
          // The owner's notes on pages are theirs alone and never reach a model (decision 213).
          .filter((r) => !(r.kind === "note" && !r.itemId))
          .map((r) => ({
            kind: r.kind,
            ...(r.pageKind ? { pageKind: r.pageKind } : {}),
            id: r.id,
            itemId: r.itemId,
            title: r.title,
            // An item marked "do not process" sends none of its content to a model (decision 285).
            snippet: r.itemId && withheld.has(r.itemId) ? null : r.snippet,
          })),
      );
    },
  };

  const ItemArgs = obj({ itemId: str() });
  const readItem: ToolRegistration<typeof ItemArgs> = {
    name: "read_item",
    description:
      "Read an item: its details, summary, key points, tags, Topics, the start of its text, and its highlights with notes.",
    parameters: ItemArgs,
    replay: "safe",
    async execute({ itemId }) {
      const library = new Library(db(), host.userId());
      const item = await library.getItem(itemId);
      if (!item) return text("No such item.", true);
      // An item marked "do not process" sends none of its content to a model (decision 285).
      if (item.doNotProcess)
        return text({
          id: item.id,
          type: item.type,
          title: item.title,
          url: item.url,
          author: item.author,
          shelf: item.shelf,
          progress: item.progress,
          doNotProcess: true,
          note: "The owner marked this item “do not process”: its text, highlights and notes are not shown to you.",
        });
      const [enrichment, content, highlights] = await Promise.all([
        itemEnrichment(db(), host.userId(), itemId),
        library.getContent(itemId),
        new Highlights(db(), host.userId()).list(itemId),
      ]);
      const notes = await new Highlights(db(), host.userId()).notes(itemId);
      return text({
        id: item.id,
        type: item.type,
        title: item.title,
        url: item.url,
        author: item.author,
        shelf: item.shelf,
        progress: item.progress,
        summary: enrichment.summary,
        keyPoints: enrichment.keyPoints,
        tags: enrichment.tags.map((t) => t.name),
        topics: enrichment.topics.map((t) => ({ id: t.id, name: t.name })),
        text: content ? describedText(content.blocks).slice(0, 4000) : null,
        highlights: highlights.map((h) => ({
          id: h.id,
          quote: h.quote,
          note:
            notes.find((n) => n.targetType === "highlight" && n.targetId === h.id)?.body ?? null,
        })),
      });
    },
  };

  const NoArgs = obj({});
  const listReading: ToolRegistration<typeof NoArgs> = {
    name: "list_reading",
    description:
      "The Reading shelf, newest save first, with triage scores, progress and when the owner last touched each item; and Up next, the few (five at most) the owner is shown first, each with its reason.",
    parameters: NoArgs,
    replay: "safe",
    async execute() {
      const { results } = await db()
        .prepare(
          `SELECT id, title, url, type, progress, reading_fraction, triage_score, touched_at FROM items
           WHERE user_id = ? AND shelf = 'reading' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 200`,
        )
        .bind(host.userId())
        .all();
      const next = await upNext(db(), host.userId());
      return text({
        upNext: next.map((e) => ({ id: e.item.id, title: e.item.title, reason: e.reason })),
        reading: results,
      });
    },
  };

  const listTopics: ToolRegistration<typeof NoArgs> = {
    name: "list_topics",
    description: "Every Topic with its id and how many items it holds.",
    parameters: NoArgs,
    replay: "safe",
    async execute() {
      const { results } = await db()
        .prepare(
          `SELECT t.id, t.name, COUNT(it.id) AS items FROM topics t
           LEFT JOIN item_topics it ON it.topic_id = t.id AND it.deleted_at IS NULL
           WHERE t.user_id = ? AND t.deleted_at IS NULL GROUP BY t.id ORDER BY items DESC, t.name`,
        )
        .bind(host.userId())
        .all();
      return text(results);
    },
  };

  const ItemReasonArgs = obj({ itemId: str(), reason: reasonField });
  const itemAction = (
    name: string,
    description: string,
    act: (a: LibrarianActions, itemId: string, reason: string) => Promise<ActionResult>,
  ): ToolRegistration<typeof ItemReasonArgs> => ({
    name,
    description,
    parameters: ItemReasonArgs,
    async execute({ itemId, reason }, api) {
      return acted(await act(actions(api.conversationId), itemId, reason));
    },
  });

  const GroupArgs = obj({
    itemId: str(),
    add: opt(arr(str({ minLength: 1, maxLength: 80 }), { maxItems: 10 })),
    remove: opt(arr(str({ minLength: 1, maxLength: 80 }), { maxItems: 10 })),
    reason: reasonField,
  });
  const groupAction = (kind: "tag" | "topic"): ToolRegistration<typeof GroupArgs> => ({
    name: kind === "tag" ? "set_tags" : "set_topics",
    description:
      kind === "tag"
        ? "Add or remove tags on an item, by name."
        : "Add an item to Topics or take it out of them, by name. New names create Topics.",
    parameters: GroupArgs,
    async execute({ itemId, add, remove, reason }, api) {
      return acted(
        await actions(api.conversationId).setGroups(kind, itemId, add ?? [], remove ?? [], reason),
      );
    },
  });

  const MergeArgs = obj({ fromTopicId: str(), intoTopicId: str(), reason: reasonField });
  const mergeTopics: ToolRegistration<typeof MergeArgs> = {
    name: "merge_topics",
    description: "Merge one Topic into another: its items move over and it is removed.",
    parameters: MergeArgs,
    async execute({ fromTopicId, intoTopicId, reason }, api) {
      return acted(await actions(api.conversationId).mergeTopics(fromTopicId, intoTopicId, reason));
    },
  };

  const findDuplicates: ToolRegistration = {
    name: "find_duplicates",
    description:
      "Groups of items that look like the same thing saved twice: the same address once tracking parameters, 'www.', a trailing slash and fragments are ignored, or the same long title.",
    parameters: NoArgs,
    replay: "safe",
    async execute() {
      return text(await duplicateGroups(db(), host.userId()));
    },
  };

  const MergeItemsArgs = obj({
    fromItemId: str({ description: "The duplicate, which is removed" }),
    intoItemId: str({ description: "The item that is kept" }),
    reason: reasonField,
  });
  const mergeItems: ToolRegistration<typeof MergeItemsArgs> = {
    name: "merge_items",
    description:
      "Merge a duplicate into the item it duplicates: its highlights, notes and Collections move to the kept item and the duplicate is removed. Refused when a highlight is not in the kept item.",
    parameters: MergeItemsArgs,
    async execute({ fromItemId, intoItemId, reason }, api) {
      const result = await actions(api.conversationId).mergeItems(fromItemId, intoItemId, reason);
      // The duplicate's source page was retired with it: it leaves meaning-based search (#261).
      if ("ok" in result) {
        const source = await db()
          .prepare("SELECT id FROM pages WHERE user_id = ? AND item_id = ? AND kind = 'source'")
          .bind(host.userId(), fromItemId)
          .first<{ id: string }>();
        if (source) {
          const { embedPage } = await import("../encyclopedia/embed");
          await embedPage(host.env(), host.userId(), source.id).catch((error) =>
            console.error("merge_items: dropping the source page's vectors failed", error),
          );
        }
      }
      return acted(result);
    },
  };

  const linkCatalogue: ToolRegistration = {
    name: "link_catalogue",
    description:
      "The types links can have, and the 40 most recent links between highlights with their explanations, to spot a relationship that keeps recurring without a type of its own.",
    parameters: NoArgs,
    replay: "safe",
    async execute() {
      const [types, links] = await Promise.all([
        db()
          .prepare(
            `SELECT key, name, definition, added_by FROM relation_types
             WHERE (user_id IS NULL OR user_id = ?) AND status = 'active' AND key <> 'links_to' ORDER BY created_at, key`,
          )
          .bind(host.userId())
          .all(),
        db()
          .prepare(
            `SELECT r.key AS type, l.explanation FROM links l JOIN relation_types r ON r.id = l.relation_type_id
             WHERE l.user_id = ? AND l.deleted_at IS NULL AND l.dismissed_at IS NULL AND l.decided_by <> 'capture'
             ORDER BY l.created_at DESC LIMIT 40`,
          )
          .bind(host.userId())
          .all(),
      ]);
      return text({ types: types.results, recentLinks: links.results });
    },
  };

  const RelationArgs = obj({
    key: str({
      description: "lowercase_with_underscores, e.g. 'refines'",
      minLength: 3,
      maxLength: 40,
    }),
    name: str({
      description: "As shown to the owner, e.g. 'refines'",
      minLength: 3,
      maxLength: 40,
    }),
    definition: str({
      description: "One sentence: 'A … B', as the starter types are defined",
      minLength: 10,
      maxLength: 200,
    }),
    reason: reasonField,
  });
  const addRelationType: ToolRegistration<typeof RelationArgs> = {
    name: "add_relation_type",
    description:
      "Add a link type to the catalogue when the same relationship keeps recurring in links and none of the types names it. New links can use it from then on.",
    parameters: RelationArgs,
    async execute({ key, name, definition, reason }, api) {
      return acted(
        await actions(api.conversationId).addRelationType(key, name, definition, reason),
      );
    },
  };

  const RenameArgs = obj({
    topicId: str(),
    name: str({ minLength: 1, maxLength: 80 }),
    reason: reasonField,
  });
  const renameTopic: ToolRegistration<typeof RenameArgs> = {
    name: "rename_topic",
    description: "Rename a Topic.",
    parameters: RenameArgs,
    async execute({ topicId, name, reason }, api) {
      return acted(await actions(api.conversationId).renameTopic(topicId, name, reason));
    },
  };

  const InterestArgs = obj({
    kind: oneOf(["topic", "author", "site"] as const),
    key: str({ minLength: 1, maxLength: 200 }),
    adjustment: num({
      minimum: -2,
      maximum: 2,
      description:
        "Added to the learned weight (which runs from -1 to 1); negative means less of it.",
    }),
    reason: reasonField,
  });
  const adjustInterest: ToolRegistration<typeof InterestArgs> = {
    name: "adjust_interest",
    description:
      "Change how much the owner wants of a Topic, author or site, when their replies or actions say so. The owner can see and correct it in Membership.",
    parameters: InterestArgs,
    async execute({ kind, key, adjustment, reason }, api) {
      return acted(await actions(api.conversationId).adjustInterest(kind, key, adjustment, reason));
    },
  };

  return [
    searchLibrary,
    readItem,
    listReading,
    listTopics,
    itemAction(
      "resurface_item",
      "Bring an item in the Archive back to Up next, when the owner just finished or highlighted something closely related to it. It returns to Reading when the owner opens it.",
      (a, id, r) => a.resurface(id, r),
    ),
    groupAction("tag"),
    groupAction("topic"),
    mergeTopics,
    renameTopic,
    findDuplicates,
    mergeItems,
    linkCatalogue,
    addRelationType,
    ...suggestTools(host),
    adjustInterest,
  ] as ToolRegistration[];
}

/** Items that look like the same thing saved twice, oldest first in each group (decision 201). */
export async function duplicateGroups(
  db: D1Database,
  userId: string,
): Promise<{ id: string; title: string | null; url: string; savedAt: number }[][]> {
  const { results } = await db
    .prepare(
      "SELECT id, title, url, created_at FROM items WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at LIMIT 5000",
    )
    .bind(userId)
    .all<{ id: string; title: string | null; url: string; created_at: number }>();
  const groups = new Map<string, typeof results>();
  for (const item of results) {
    const keys = [`url:${sameAddress(item.url)}`];
    const title = item.title?.trim().toLowerCase();
    if (title && title.length >= 20) keys.push(`title:${title}`);
    for (const key of keys) groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const seen = new Set<string>();
  const out: { id: string; title: string | null; url: string; savedAt: number }[][] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const signature = group.map((i) => i.id).join(",");
    if (seen.has(signature)) continue;
    seen.add(signature);
    out.push(group.map((i) => ({ id: i.id, title: i.title, url: i.url, savedAt: i.created_at })));
    if (out.length >= 20) break;
  }
  return out;
}

/** Which of these items the owner marked "do not process". */
export async function doNotProcess(
  db: D1Database,
  userId: string,
  itemIds: string[],
): Promise<Set<string>> {
  if (!itemIds.length) return new Set();
  const { results } = await db
    .prepare(
      // From the ids to the items, in that order (`CROSS JOIN`): asked as "id IN (...)", the
      // member's whole library is read to find them (issue #505).
      "SELECT i.id FROM json_each(?2) j CROSS JOIN items i ON i.id = j.value WHERE i.user_id = ?1 AND i.do_not_process = 1",
    )
    .bind(userId, JSON.stringify([...new Set(itemIds)]))
    .all<{ id: string }>();
  return new Set(results.map((r) => r.id));
}
