/**
 * What `read_page` answers (decision 1835): a section with the sources it cites, a page's lead and
 * outline, or the whole page. A result stays in a run's transcript and is sent again with each of
 * its later turns, so every part of it has a fixed most, whatever the page cites.
 */
import type { Page, PageComment } from "@library/schema";
import { asOfLabel } from "../encyclopedia/dates";
import { citationsIn, hasSection, refKey, sections } from "../encyclopedia/text";

/** A page this short is given whole: asking again for a section would cost more than it saves. */
const SHORT_PAGE = 3_000;
/** Characters of one source's words, as in a compile run's prompt, and of all of them together: a
 * source has two such texts, its own and the passages the part rests on. */
const QUOTE_CHARS = 800;
const QUOTES_TOGETHER = 12_000;
const LEAST_QUOTE = 120;
const SOURCES_SHOWN = 60;
const LINKS_SHOWN = 30;
const COMMENTS_SHOWN = 5;
/** The most a result may hold, which a test keeps it to. */
export const READ_PAGE_CHARS = 60_000;

const clip = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most).trimEnd()}…` : text;

/** Whether any of a comment's thread was written by an outside assistant. */
const fromOutside = (c: PageComment) =>
  c.author === "assistant" || c.messages.some((m) => m.author === "assistant");

/** The open comments a run is shown, and how many others wait for a run of their own. */
export function commentsFor(page: Page, ownCommentId: string | null) {
  const open = page.comments.filter((c) => c.state !== "answered");
  const shown = open
    .filter((c) => c.id === ownCommentId || !fromOutside(c))
    .slice(0, COMMENTS_SHOWN);
  return { shown, others: open.length - shown.length };
}

/** The sources a part of a page cites, each with the words of it that the part rests on. */
function sourcesOf(page: Page, before: string, part: string, withheld: Set<string>) {
  const cited = new Set(citationsIn(part).map(refKey));
  const count = (text: string, mark: string) => text.split(mark).length - 1;
  const sources = page.citations.filter((c) => cited.has(`${c.type}:${c.id}`));
  const shown = sources.slice(0, SOURCES_SHOWN);
  const each = Math.max(
    LEAST_QUOTE,
    Math.min(QUOTE_CHARS, Math.floor(QUOTES_TOGETHER / Math.max(1, 2 * shown.length))),
  );
  return {
    cites: shown.map((c) => {
      const mark = `[${c.type}:${c.id}]`;
      const kept = Boolean(c.itemId && withheld.has(c.itemId));
      const from = count(before, mark);
      // For an item, the passages its sentences here rest on; they share the room of one quote.
      const says = [
        ...new Set(
          (c.passages ?? [])
            .slice(from, from + count(part, mark))
            .flatMap((p) => (p ? [p.quote] : [])),
        ),
      ].join(" … ");
      return {
        ref: mark,
        item: c.itemId,
        title: c.title && clip(c.title, 120),
        shelf: c.shelf,
        asOf: asOfLabel(c.asOf),
        quote: !kept && c.quote ? clip(c.quote, each) : undefined,
        says: !kept && says ? clip(says, each) : undefined,
      };
    }),
    ...(sources.length > shown.length ? { moreSources: sources.length - shown.length } : {}),
  };
}

/** The answer, or null when the page has no section with that heading. */
export function pageForRun(
  page: Page,
  asked: { section?: string | undefined; whole?: boolean | undefined },
  withheld: Set<string>,
  ownCommentId: string | null,
): Record<string, unknown> | null {
  const head = {
    id: page.id,
    kind: page.kind,
    title: page.title,
    summary: page.summary,
    status: page.status,
  };
  const parts = sections(page.body);
  if (asked.section !== undefined && !asked.whole) {
    if (!hasSection(page.body, asked.section)) return null;
    const wanted = asked.section.trim().toLowerCase();
    const at = parts.findIndex((s) => s.heading.trim().toLowerCase() === wanted);
    const before = parts
      .slice(0, Math.max(0, at))
      .map((s) => s.text)
      .join("\n");
    const text = parts[at]?.text ?? "";
    return {
      ...head,
      section: asked.section,
      body: text,
      ...sourcesOf(page, before, text, withheld),
    };
  }
  const whole = asked.whole || page.body.length <= SHORT_PAGE;
  const lead = parts[0]?.heading ? "" : (parts[0]?.text ?? "");
  const body = whole ? page.body : lead;
  const { shown, others } = commentsFor(page, ownCommentId);
  return {
    ...head,
    unreadOnly: page.unreadOnly,
    ...(whole ? { body } : { lead: body }),
    ...(whole
      ? {}
      : {
          sections: parts
            .filter((s) => s.heading)
            .map((s) => ({ heading: s.heading, characters: s.text.length })),
          note: "Only the lead is shown. Read a section by its heading (section), or the whole page (whole).",
        }),
    ...sourcesOf(page, "", body, withheld),
    links: page.links.slice(0, LINKS_SHOWN).map((l) => ({
      relation: l.relation.key,
      direction: l.direction,
      page: `[page:${l.page.id}]`,
      title: clip(l.page.title, 120),
    })),
    openComments: shown.map((c) => ({
      id: c.id,
      author: c.author,
      kind: c.kind,
      mark: c.mark,
      quote: c.quote && clip(c.quote, 400),
      said: clip(c.messages.at(-1)?.body ?? "", 1_000),
    })),
    ...(others ? { commentsWaitingForTheirOwnAnswer: others } : {}),
  };
}
