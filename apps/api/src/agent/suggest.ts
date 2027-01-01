/**
 * The tools a suggestion is made with: the web search, and the Acquisition it may become. What a
 * run may suggest is what it was shown (`run-notes.ts`), unless the owner asked.
 */

import type { ToolRegistration } from "@earendil-works/pi-durable";
import { arr, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { BudgetRefused, type WebResult } from "@library/ai";
import type { AcquisitionOrigin, Boldness } from "@library/schema";
import { modelsFor } from "../ai";
import { LibrarianActions } from "../librarian";
import { Members } from "../membership";
import { anchorsOf, quotesPrivateText, specificity, topicNames } from "../specific";
import { instructionOf } from "./cards";
import { acted, text } from "./output";
import { noteShown, shownAddresses } from "./run-notes";
import type { ToolHost } from "./tools";

/** Most web searches one discovery run may make (decision 186). */
export const SEARCHES_PER_RUN = 6;
/** Most web searches one upkeep run may make to fill the gaps it finds (decision 214). */
export const GAP_SEARCHES_PER_RUN = 3;
/** Most web searches one Chat answer may make (decision 268). */
export const CHAT_SEARCHES_PER_RUN = 3;

/** Most Acquisitions one run may propose, by Membership boldness. */
export const PROPOSALS_PER_RUN: Record<Boldness, number> = { cautious: 3, balanced: 5, bold: 10 };

/** The web search and the suggestion, for the run a conversation belongs to. */
export function suggestTools(host: ToolHost): ToolRegistration[] {
  const actions = (conversation: unknown) =>
    new LibrarianActions(host.env().DB, host.userId(), host.run(String(conversation))?.id ?? null);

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
      // In Chat a result is referred to by its number among all its run found (decision 1817).
      const found = run.kind === "chat" ? shownAddresses(host.notes, run.id) : [];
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
          ...(found.length ? { number: found.findIndex((page) => page.url === r.url) + 1 } : {}),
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

  return [searchWeb, proposeAcquisition] as ToolRegistration[];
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
