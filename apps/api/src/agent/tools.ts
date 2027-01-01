/**
 * The Librarian's tools, as a Pi extension (decision 36). Read tools use the same data access as
 * the API; every tool that changes the library goes through `LibrarianActions`, which writes the
 * activity record with the reason the model gave. No tool deletes anything permanently: there is
 * no such operation to call (a test checks this module and the actions it uses).
 */
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { arr, int, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { BudgetRefused, type WebResult } from "@library/ai";
import { describedText } from "@library/reader/text";
import type { AcquisitionOrigin, Boldness } from "@library/schema";
import { modelsFor } from "../ai";
import { itemEnrichment } from "../enrichment";
import { Highlights } from "../highlights";
import { type ActionResult, LibrarianActions } from "../librarian";
import { Library } from "../library";
import { Members } from "../membership";
import { upNext } from "../review";
import { search } from "../search";
import { anchorsOf, quotesPrivateText, specificity, topicNames } from "../specific";
import { instructionOf } from "./cards";
import { noteShown, type RunNotes, shownAddresses } from "./run-notes";
import type { AgentTaskKind } from "./runtime";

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

/** Most web searches one discovery run may make (decision 186). */
export const SEARCHES_PER_RUN = 6;
/** Most web searches one upkeep run may make to fill the gaps it finds (decision 214). */
export const GAP_SEARCHES_PER_RUN = 3;
/** Most web searches one Chat answer may make (decision 268). */
export const CHAT_SEARCHES_PER_RUN = 3;

/** Most Acquisitions one run may propose, by Membership boldness. */
export const PROPOSALS_PER_RUN: Record<Boldness, number> = { cautious: 3, balanced: 5, bold: 10 };

type Output = { output: { type: "text"; text: string }[]; isError?: boolean };
const text = (value: unknown, isError = false): Output => ({
  output: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
  ...(isError ? { isError } : {}),
});
const acted = (result: ActionResult): Output =>
  "ok" in result ? text(`Done: ${result.summary}.`) : text(`Not done: ${result.error}.`, true);

const reasonField = str({
  description: "Why, in one or two sentences the owner will read in the activity log.",
  minLength: 3,
  maxLength: 600,
});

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

  const WebArgs = obj({
    query: str({
      description: "What to look for, as you would type it into a search engine",
      minLength: 2,
      maxLength: 300,
    }),
  });
  const searchWeb: ToolRegistration<typeof WebArgs> = {
    name: "search_web",
    description: `Search the web (only in a discovery run, at most ${SEARCHES_PER_RUN} searches; to fill a gap in an upkeep run, at most ${GAP_SEARCHES_PER_RUN}; or in Chat, at most ${CHAT_SEARCHES_PER_RUN}). Returns addresses with a title and a description; each says whether it is already in the library, already suggested or declined. Results never go into a page: suggest them as Acquisitions, or in Chat mention them only in the part of the answer that comes from outside the library.`,
    parameters: WebArgs,
    replay: "safe",
    async execute({ query }, api) {
      const run = host.run(String(api.conversationId));
      if (run?.kind !== "discover" && run?.kind !== "upkeep" && run?.kind !== "chat")
        return text("Not done: web search is only for discovery, upkeep and Chat.", true);
      const cap =
        run.kind === "upkeep"
          ? GAP_SEARCHES_PER_RUN
          : run.kind === "chat"
            ? CHAT_SEARCHES_PER_RUN
            : SEARCHES_PER_RUN;
      // A search goes to an outside provider: it names an idea or a title, never a passage the
      // owner kept (decision 460). In Chat the owner's own question may quote anything.
      const asked =
        run.kind === "chat" &&
        (await instructionOf(host.env().DB, host.userId(), run))?.author === "owner";
      if (!asked && (await quotesPrivateText(host.env().DB, host.userId(), query)))
        return text(
          "Not done: the search repeats the owner's highlight or note word for word; search for the idea, name or title instead.",
          true,
        );
      // Searches made by each run, so one run cannot search without end.
      if (!host.notes.take(run.id, "search", cap))
        return text(`Not done: at most ${cap} searches per run.`, true);
      const env = host.env();
      let results: WebResult[];
      try {
        // A search the owner's question needs is standard work, like Chat itself (decision 159).
        results = await (await modelsFor(env, host.userId())).webSearch(
          query,
          run.kind === "chat" ? "standard" : "optional",
        );
      } catch (error) {
        if (error instanceof BudgetRefused) return text("Not done: discovery waits for now.", true);
        return text(`Not done: the search failed (${(error as Error).message}).`, true);
      }
      if (!results.length) return text("No results.");
      noteShown(host.notes, run.id, {
        addresses: results.map((r) => ({ url: r.url, title: r.title || null })),
      });
      const urls = results.map((r) => r.url);
      const marks = `(${urls.map(() => "?").join(", ")})`;
      const [saved, suggested] = await Promise.all([
        env.DB.prepare(
          `SELECT url FROM items WHERE user_id = ? AND deleted_at IS NULL AND url IN ${marks}`,
        )
          .bind(host.userId(), ...urls)
          .all<{ url: string }>(),
        env.DB.prepare(`SELECT url, state FROM acquisitions WHERE user_id = ? AND url IN ${marks}`)
          .bind(host.userId(), ...urls)
          .all<{ url: string; state: string }>(),
      ]);
      const inLibrary = new Set(saved.results.map((r) => r.url));
      const status = new Map(suggested.results.map((r) => [r.url, r.state]));
      return text(
        results.map((r) => ({
          url: r.url,
          title: r.title,
          description: r.description?.slice(0, 500) ?? null,
          modified: r.modified,
          ...(inLibrary.has(r.url)
            ? { already: "in the library" }
            : status.get(r.url) === "declined"
              ? { already: "declined by the owner" }
              : status.has(r.url)
                ? { already: "suggested" }
                : {}),
        })),
      );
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

  const ProposeArgs = obj({
    entryId: opt(str({ description: "The feed entry, when the suggestion is one" })),
    url: opt(str({ description: "The address, when the suggestion is not an entry" })),
    title: opt(
      str({
        description: "Only in Chat; otherwise the title is the one its source gives it",
        maxLength: 300,
      }),
    ),
    reason: str({
      description:
        "Why the owner would want it, in one or two sentences shown on its card: name the item, highlight or page it builds on and what it adds to it. Never a description of a broad subject.",
      minLength: 3,
      maxLength: 600,
    }),
    because: opt(
      arr(
        obj({
          type: oneOf(["item", "highlight", "page"] as const),
          id: str(),
        }),
        {
          maxItems: 5,
          description:
            "The owner's own items, highlights or pages this builds on; required when you suggest on your own (not in Chat)",
        },
      ),
    ),
  });
  const proposeAcquisition: ToolRegistration<typeof ProposeArgs> = {
    name: "propose_acquisition",
    description:
      "Suggest content for Acquisitions. It enters the library only if the owner accepts. Give an entryId for a feed entry, or a url for a reference. On your own, every suggestion builds on something the owner saved, highlighted or has in the Encyclopedia (because), and is never a primer or overview: those are refused.",
    parameters: ProposeArgs,
    async execute({ entryId, url, title, reason, because }, api) {
      const run = host.run(String(api.conversationId));
      const env = host.env();
      const membership = await new Members(env.DB, host.userId()).get();
      const cap = PROPOSALS_PER_RUN[membership.settings.boldness];
      if (run) {
        const made = await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM activities WHERE user_id = ? AND run_id = ? AND action = 'propose_acquisition'",
        )
          .bind(host.userId(), run.id)
          .first<{ n: number }>();
        if ((made?.n ?? 0) >= cap)
          return text(`Not done: at most ${cap} suggestions per run (Membership boldness).`, true);
      }
      let address = url ?? null;
      let name = title ?? null;
      // When the owner asked, in Chat or in a comment, any address may be suggested (decision
      // 212). A run of the Librarian's own suggests only what it was shown, under the name its
      // source gives it (decision 1593).
      const asked =
        run?.kind === "chat" ||
        (run?.kind === "comment" &&
          (await instructionOf(env.DB, host.userId(), run))?.author === "owner");
      if (!asked) {
        if (!run) return text("Not done: this run is not known.", true);
        const shown = entryId
          ? host.notes.has(run.id, "entry", entryId)
          : run.kind !== "periodicals" &&
            address !== null &&
            shownAddresses(host.notes, run.id).find(
              (a) => sameAddress(a.url) === sameAddress(address ?? ""),
            );
        if (!shown)
          return text(
            run.kind === "periodicals"
              ? "Not done: suggest an entry from the list, by its entryId."
              : "Not done: suggest only an address you were shown, exactly as it was given.",
            true,
          );
        name = null;
        if (shown !== true) {
          address = shown.url;
          name = shown.title?.slice(0, 300) ?? null;
        }
      }
      if (entryId) {
        const entry = await env.DB.prepare(
          "SELECT url, title FROM entries WHERE user_id = ? AND id = ? AND deleted_at IS NULL",
        )
          .bind(host.userId(), entryId)
          .first<{ url: string; title: string | null }>();
        if (!entry) return text("Not done: no such entry.", true);
        address = entry.url;
        name = name ?? entry.title;
      }
      if (!address) return text("Not done: give an entryId or a url.", true);
      // A cited page is often named after the very passage that was highlighted, so a reference is
      // held to the length alone.
      if (
        !asked &&
        (tailOf(address).length > MAX_ADDRESS_TAIL ||
          (run?.kind !== "references" && (await repeatsWords(env.DB, host.userId(), address))))
      )
        return text("Not done: that address carries more than an address.", true);
      // In Chat the card is the owner's request, shown in the answer as well (decision 212).
      let chatMessageId: string | null = null;
      if (run?.kind === "chat") {
        const words = await instructionOf(env.DB, host.userId(), run);
        if (words?.author !== "owner")
          return text(
            "Not done: an outside assistant's question gets an answer, not cards on the owner's board.",
            true,
          );
        chatMessageId = run.chatMessageId ?? null;
      }
      const origin: AcquisitionOrigin = entryId
        ? "periodicals"
        : run?.kind === "references"
          ? "reference"
          : "web_search";
      // What the Librarian suggests on its own must be tied to the owner's material (issue
      // #160); a highlighted citation already is, and in Chat the owner asked for it.
      if (run && run.kind !== "chat" && origin !== "reference") {
        const refused = await specificity(env.DB, host.userId(), {
          words: reason,
          refs: because ?? [],
          suggestion: { title: name, url: address },
          topicNames: await topicNames(env.DB, host.userId()),
        });
        if (refused) return text(`Not done: ${refused}.`, true);
      }
      return acted(
        await actions(api.conversationId).proposeAcquisition({
          url: address,
          title: name,
          reason,
          origin,
          entryId: entryId ?? null,
          highlightId: origin === "reference" ? (run?.highlightId ?? null) : null,
          chatMessageId,
          // Only the owner's own material that exists goes on the card.
          because: (await anchorsOf(env.DB, host.userId(), because ?? [])).map(({ type, id }) => ({
            type,
            id,
          })),
        }),
      );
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
    searchWeb,
    proposeAcquisition,
    adjustInterest,
  ] as ToolRegistration[];
}

/** The longest path and query, in characters, of an address the Librarian suggests by itself. */
const MAX_ADDRESS_TAIL = 1000;

/** An address's path and query; empty when it is no address, which `proposeAcquisition` says. */
function tailOf(address: string): string {
  if (!URL.canParse(address)) return "";
  const { pathname, search: query } = new URL(address);
  return pathname + query;
}

/** Whether an address repeats the owner's highlights or notes, as a web search may not either. */
async function repeatsWords(db: D1Database, userId: string, address: string): Promise<boolean> {
  let words = tailOf(address).replaceAll(/[+_]/g, " ");
  try {
    words = decodeURIComponent(words);
  } catch {
    // Not every address decodes; it is read as it is.
  }
  return quotesPrivateText(db, userId, words);
}

/** Query parameters that only track where a click came from. */
const TRACKING = /^(utm_\w+|fbclid|gclid|mc_cid|mc_eid|ref|ref_src|s)$/i;

/** An address with the parts that do not change what it points to taken off. */
export function sameAddress(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    for (const key of [...u.searchParams.keys()])
      if (TRACKING.test(key)) u.searchParams.delete(key);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const path = u.pathname.replace(/\/+$/, "") || "/";
    return `${host}${path}${u.searchParams.size ? `?${u.searchParams}` : ""}`;
  } catch {
    return url;
  }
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
