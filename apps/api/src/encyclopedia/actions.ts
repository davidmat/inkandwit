/**
 * What the Librarian does to the Encyclopedia (decision 213: it creates, splits, merges and
 * retires pages, links them and adds page kinds). Every method checks the body it is given
 * (`./text.ts`: each sentence cites the library, quotes are word for word, English, within the
 * size limit) and writes the change, the new revision with its citations, the search index and an
 * activity record whose undo puts the page back, in one transaction. The owner never writes a
 * page; there is no route for it (decision 216).
 */
import type { ActivityOrigin, ActivityRole, PageRevisionCause } from "@library/schema";
import { Activities, type UndoStep } from "../activity";
import { changeRow } from "../changes";
import type { ActionResult } from "../librarian";
import { indexStatements, unindexStatements } from "../search";
import { newId, now } from "../util";
import { titlesAlike } from "./claims";
import { Encyclopedia, type PageRow } from "./pages";
import {
  type BodyProblems,
  type CitedSource,
  checkBody,
  citationsIn,
  describeProblems,
  doubtsIn,
  doubtsOf,
  hasSection,
  normalise,
  passagesIn,
  problemCount,
  refKey,
  replaceSection,
  sentencesOf,
} from "./text";

/** Pages saved from Chat (decision 270): the owner's question and the answer as given. */
const ANSWER_KIND = "answer";

export type PageActionResult =
  | {
      ok: true;
      activityId: string;
      summary: string;
      pageId: string;
      /** Other pages the action wrote (a split's parts), to embed beside `pageId`. */
      alsoWrote?: string[];
    }
  | { error: string };

/** What a write over a page that changed since it was read is told (issue #258). */
export const PAGE_CHANGED =
  "the page changed while you wrote this (another revision was saved first); read it again and redo your change on what it says now";

/** Whether a batch failed because a page it revises changed since it was read. */
export function pageChanged(error: unknown): boolean {
  return /constraint failed: page_revisions\.(revision|page_id)/.test(String(error));
}

/**
 * Runs a writer that reads its pages and then revises them, again from the start when a page
 * changed in between (a Librarian revision landing first): for system writers, which have no
 * model to tell to read the page again (issue #258).
 */
export async function retryOnPageChange<T>(work: () => Promise<T>, tries = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= tries || !pageChanged(error)) throw error;
    }
  }
}

/** The page columns an undo puts back. */
export function pageState(page: PageRow): Record<string, string | number | null> {
  return {
    title: page.title,
    summary: page.summary,
    body: page.body,
    revision: page.revision,
    status: page.status,
    merged_into: page.merged_into,
    generated_at: page.generated_at,
  };
}

interface Revision {
  title: string;
  summary: string;
  body: string;
  cause: PageRevisionCause;
  activityId: string | null;
  status?: "active" | "retired";
  mergedInto?: string | null;
}

export class EncyclopediaActions {
  private readonly activities: Activities;
  readonly pages: Encyclopedia;

  constructor(
    private readonly db: D1Database,
    readonly userId: string,
    private readonly runId: string | null = null,
    private readonly actor: { role: ActivityRole; origin: ActivityOrigin | null } = {
      role: "librarian",
      origin: null,
    },
  ) {
    this.activities = new Activities(db, userId);
    this.pages = new Encyclopedia(db, userId);
  }

  /** Checks a body against the library. Source pages keep their item's language. */
  async check(
    body: string,
    options: Parameters<typeof checkBody>[2] = {},
  ): Promise<{ problems: BodyProblems; sources: Map<string, CitedSource> }> {
    const sources = await this.pages.resolve(citationsIn(body));
    return { problems: checkBody(body, sources, options), sources };
  }

  /**
   * The statements that make `next` a page's current revision: the revision row, its citations,
   * the page itself, its change row and its search entry.
   */
  async revisionStatements(
    page: Pick<PageRow, "id" | "item_id" | "kind"> &
      Partial<Pick<PageRow, "revision" | "updated_at">>,
    next: Revision,
    sources: Map<string, CitedSource>,
    at: number,
  ): Promise<{ revision: number; statements: D1PreparedStatement[] }> {
    const last = await this.db
      .prepare(
        "SELECT revision AS n, doubts FROM page_revisions WHERE user_id = ? AND page_id = ? ORDER BY revision DESC LIMIT 1",
      )
      .bind(this.userId, page.id)
      .first<{ n: number; doubts: string | null }>();
    const revision = (last?.n ?? 0) + 1;
    // How often upkeep was handed a sentence that stays is carried over (decision 1832).
    const looked = doubtsOf(last?.doubts);
    const status = next.status ?? "active";
    // A page read before this revision was written must not have changed since (issue #258): the
    // revision number is taken only while the page still has the revision and time that were read,
    // or it is NULL and the whole batch fails (`PageChanged`), instead of writing over a revision
    // another run made meanwhile. A run writing the same revision number fails on UNIQUE the same way.
    const read = page.revision !== undefined && page.updated_at !== undefined;
    const statements: D1PreparedStatement[] = [
      this.db
        .prepare(
          `INSERT INTO page_revisions (id, user_id, page_id, revision, title, summary, body, cause, activity_id, doubts, created_at)
           VALUES (?, ?, ?, ${read ? "(SELECT ? FROM pages WHERE user_id = ? AND id = ? AND revision = ? AND updated_at = ?)" : "?"}, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          newId(),
          this.userId,
          page.id,
          revision,
          ...(read ? [this.userId, page.id, page.revision, page.updated_at] : []),
          next.title,
          next.summary,
          next.body,
          next.cause,
          next.activityId,
          page.kind === "source" ? null : JSON.stringify(doubtsIn(next.body, sources, looked)),
          at,
        ),
      this.db
        .prepare(
          `UPDATE pages SET title = ?, summary = ?, body = ?, revision = ?, status = ?, merged_into = ?,
             generated_at = ?, updated_at = ? WHERE user_id = ? AND id = ?`,
        )
        .bind(
          next.title,
          next.summary,
          next.body,
          revision,
          status,
          next.mergedInto ?? null,
          at,
          at,
          this.userId,
          page.id,
        ),
      changeRow(this.db, this.userId, "page", page.id, {
        title: next.title,
        summary: next.summary,
        revision,
        status,
        mergedInto: next.mergedInto ?? null,
        updatedAt: at,
      }),
    ];
    const passages = passagesIn(next.body, sources);
    for (const ref of citationsIn(next.body)) {
      const source = sources.get(refKey(ref));
      statements.push(
        this.db
          .prepare(
            `INSERT INTO page_citations (id, user_id, page_id, revision, target_type, target_id, item_id, passages, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            newId(),
            this.userId,
            page.id,
            revision,
            ref.type,
            ref.id,
            source?.itemId ?? null,
            ref.type === "item" ? JSON.stringify(passages.get(refKey(ref)) ?? []) : null,
            at,
          ),
      );
    }
    statements.push(
      // A source page restates its item, which search finds already (decisions 256 and 1854).
      ...(status === "active" && page.kind !== "source"
        ? indexStatements(
            this.db,
            this.userId,
            "page",
            page.id,
            page.item_id,
            next.title,
            `${next.summary}\n${next.body}`,
          )
        : unindexStatements(this.db, this.userId, "page", page.id)),
    );
    return { revision, statements };
  }

  /**
   * Pages titled in nearly the same words, of any kind: not a source page, nor a Topic's, which
   * goes by its Topic's name, nor an answer saved from Chat. None for the very same title and
   * kind, which `createPage` refuses by itself.
   */
  async titledLike(title: string): Promise<{ id: string; kind: string; title: string }[]> {
    const words = [...new Set(title.match(/[\p{L}\p{N}]{3,}/gu) ?? [])].slice(0, 8);
    if (!words.length) return [];
    const { results } = await this.db
      .prepare(
        `SELECT p.id, p.kind, p.title FROM search_index s JOIN pages p ON p.id = s.target_id
         WHERE search_index MATCH ? AND s.user_id = ? AND s.kind = 'page' AND p.user_id = ?
           AND p.kind NOT IN ('source', 'topic', '${ANSWER_KIND}') AND p.status = 'active' AND p.deleted_at IS NULL
         ORDER BY rank LIMIT 50`,
      )
      .bind(`title : (${words.map((w) => `"${w}"`).join(" OR ")})`, this.userId, this.userId)
      .all<{ id: string; kind: string; title: string }>();
    return results.filter((p) => titlesAlike(p.title, title)).slice(0, 3);
  }

  private async kindExists(kind: string): Promise<boolean> {
    const row = await this.db
      .prepare(
        "SELECT 1 FROM page_kinds WHERE (user_id IS NULL OR user_id = ?) AND key = ? AND status = 'active' AND deleted_at IS NULL",
      )
      .bind(this.userId, kind)
      .first();
    return Boolean(row);
  }

  private async titleTaken(kind: string, title: string, except = ""): Promise<boolean> {
    const row = await this.db
      .prepare(
        `SELECT 1 FROM pages WHERE user_id = ? AND kind = ? AND title = ? COLLATE NOCASE AND id <> ?
           AND status = 'active' AND deleted_at IS NULL`,
      )
      .bind(this.userId, kind, title.trim(), except)
      .first();
    return Boolean(row);
  }

  private record(
    draft: { action: string; targetId: string; summary: string; reason: string; undo: UndoStep[] },
    at: number,
  ) {
    return this.activities.record(
      {
        role: this.actor.role,
        origin: this.actor.origin,
        targetType: "page",
        runId: this.runId,
        ...draft,
      },
      at,
    );
  }

  /** Creates a page, optionally filed under parent pages (a page can have several parents). */
  async createPage(input: {
    kind: string;
    title: string;
    summary: string;
    body: string;
    reason: string;
    parents?: { pageId: string; relation: string; explanation: string }[];
    cause?: PageRevisionCause;
  }): Promise<PageActionResult> {
    if (input.kind === "source")
      return {
        error: "source pages are written from their item, one per item, by the library itself",
      };
    if (!(await this.kindExists(input.kind)))
      return { error: `there is no page kind "${input.kind}" (add it with add_page_kind first)` };
    const title = input.title.trim();
    if (await this.titleTaken(input.kind, title))
      return { error: `a ${input.kind} page called “${title}” exists: revise it instead` };
    // A saved Chat answer keeps the owner's question and the answer as given (decision 561).
    const { problems, sources } = await this.check(input.body, {
      style: input.kind !== ANSWER_KIND,
      heading: `${input.title}\n\n${input.summary}`,
    });
    if (problemCount(problems)) return { error: describeProblems(problems, input.body) };
    const at = now();
    const id = newId();
    const linkStatements: D1PreparedStatement[] = [];
    const undo: UndoStep[] = [{ op: "remove", table: "pages", id }];
    for (const parent of input.parents ?? []) {
      const made = await this.linkStatements(
        id,
        parent.pageId,
        parent.relation,
        parent.explanation,
        at,
        true,
      );
      if ("error" in made) return made;
      linkStatements.push(...made.statements);
      undo.push({ op: "remove", table: "page_links", id: made.id });
    }
    const { id: activityId, statements: log } = this.record(
      {
        action: "create_page",
        targetId: id,
        summary: `Wrote a ${input.kind} page, “${title}”`,
        reason: input.reason,
        undo,
      },
      at,
    );
    const page = { id, item_id: null, kind: input.kind };
    const { statements } = await this.revisionStatements(
      page,
      {
        title,
        summary: input.summary,
        body: input.body,
        cause: input.cause ?? "compile",
        activityId,
      },
      sources,
      at,
    );
    await this.db.batch([
      ...this.insertPage(id, input.kind, title, input.summary, at),
      ...statements,
      ...linkStatements,
      ...log,
    ]);
    return { ok: true, activityId, summary: `Wrote “${title}”`, pageId: id };
  }

  /**
   * Runs a batch that writes revisions of pages read earlier. When one of them changed meanwhile
   * (`revisionStatements`), nothing is written and the caller is told to read the page again.
   */
  private async commitRevision(
    statements: D1PreparedStatement[],
  ): Promise<{ error: string } | null> {
    try {
      await this.db.batch(statements);
      return null;
    } catch (error) {
      if (pageChanged(error)) return { error: PAGE_CHANGED };
      throw error;
    }
  }

  /** A new page's row, with the fields its revision's change row does not carry. */
  private insertPage(id: string, kind: string, title: string, summary: string, at: number) {
    return [
      this.db
        .prepare(
          "INSERT INTO pages (id, user_id, kind, title, summary, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(id, this.userId, kind, title, summary, at, at),
      changeRow(this.db, this.userId, "page", id, { kind, createdAt: at }),
    ];
  }

  /**
   * Rewrites one section of a page (decision 214: only the sections new material touches), or
   * its title and summary. Every other section stays exactly as it was.
   */
  async writeSection(input: {
    pageId: string;
    heading: string;
    text: string;
    rename?: string | undefined;
    title?: string | undefined;
    summary?: string | undefined;
    reason: string;
    cause?: PageRevisionCause;
  }): Promise<PageActionResult> {
    const page = await this.pages.row(input.pageId);
    if (page?.status !== "active") return { error: "no such page" };
    if (page.kind === "source")
      return { error: "a source page is written from its item; write about it on other pages" };
    if (input.rename?.trim()) {
      if (!input.heading.trim()) return { error: "the lead has no heading to rename" };
      if (!hasSection(page.body, input.heading))
        return { error: `no section headed “${input.heading}” to rename` };
      const sameName = input.rename.trim().toLowerCase() === input.heading.trim().toLowerCase();
      if (!sameName && hasSection(page.body, input.rename))
        return {
          error: `a section is already headed “${input.rename}”: fold one into the other and remove it (empty text) first`,
        };
    }
    const body = replaceSection(page.body, input.heading, input.text, input.rename);
    // A Topic's page is made empty, before anything is known of it. What the index, a search and
    // the next run show of a page is its summary, so the first text brings one (#1020).
    if (!page.body.trim() && body.trim() && !(input.summary ?? page.summary).trim())
      return {
        error:
          "the page has no summary yet: give one with its first text, one line on what the subject is or claims",
      };
    const title = input.title?.trim() || page.title;
    if (title !== page.title && (await this.titleTaken(page.kind, title, page.id)))
      return { error: `a ${page.kind} page called “${title}” exists` };
    return this.revise(page, {
      title,
      summary: input.summary ?? page.summary,
      body,
      reason: input.reason,
      cause: input.cause ?? "compile",
      action: "revise_page",
      summaryLine: `Revised “${title}”${input.heading ? ` (${input.heading})` : ""}`,
    });
  }

  /**
   * Makes a page say again what one of its versions said, because the owner asked (decision 1839):
   * a revision of its own, so nothing of the history is lost, with an undo like any other. What
   * that version said of something deleted since stays out. It is not held to checks made after it
   * was written; a sentence they would doubt is marked.
   */
  async putBack(pageId: string, revision: number): Promise<PageActionResult | "missing"> {
    const page = await this.pages.row(pageId);
    const version = page && (await this.pages.version(pageId, revision));
    if (!page || !version) return "missing";
    if (page.status !== "active") return { error: "This page was retired." };
    if (page.kind === "source")
      return { error: "This page is written from its item, and follows what the item says." };
    if (!sentencesOf(version.body).length)
      return { error: "Everything this version said rested on things you deleted since." };
    // A Topic's page is called as its Topic is, and no two pages of a kind have one title.
    const title =
      page.kind === "topic" || (await this.titleTaken(page.kind, version.title, page.id))
        ? page.title
        : version.title;
    if (version.body === page.body && version.summary === page.summary && title === page.title)
      return { error: "This is what the page says now." };
    const sources = await this.pages.resolve(citationsIn(version.body));
    const at = now();
    const summary = `Put “${title}” back to version ${revision}`;
    const { id: activityId, statements: log } = this.record(
      {
        action: "restore_revision",
        targetId: page.id,
        summary,
        reason: "You asked for this version back.",
        undo: [{ op: "set", table: "pages", id: page.id, values: pageState(page) }],
      },
      at,
    );
    const { statements } = await this.revisionStatements(
      page,
      {
        title,
        summary: version.summary,
        body: version.body,
        cause: "restore",
        activityId,
      },
      sources,
      at,
    );
    try {
      await this.db.batch([...statements, ...log]);
    } catch (error) {
      if (pageChanged(error)) return { error: "The page was changed just now. Look at it again." };
      throw error;
    }
    return { ok: true, activityId, pageId: page.id, summary };
  }

  /**
   * A fact stands on one page (decision 1594): why a Topic's page may not say this, when a sentence
   * new to it stands word for word on another page, or on one of the parts split off it now. Only
   * the overview is held to it: a subject's page takes its sentences from the Topic's first, and
   * the Topic's page loses them after.
   */
  private async saidElsewhere(
    pages: Pick<PageRow, "id" | "kind">[],
    body: string,
    before: string,
    parts: { title: string; body: string }[] = [],
  ): Promise<string | null> {
    if (!pages.some((p) => p.kind === "topic")) return null;
    const keys = (text: string) => new Set(sentencesOf(text).map((s) => normalise(s.text)));
    const stood = keys(before);
    const fresh = sentencesOf(body).filter((s) => !stood.has(normalise(s.text)));
    const cited = [
      ...new Map(fresh.flatMap((s) => s.refs).map((r) => [refKey(r), [r.type, r.id]])).values(),
    ];
    const others = [...parts];
    if (cited.length) {
      const { results } = await this.db
        .prepare(
          `SELECT DISTINCT p.id, p.title, p.body FROM json_each(?1) j
           CROSS JOIN page_citations c ON c.user_id = ?2 AND c.target_type = json_extract(j.value, '$[0]')
             AND c.target_id = json_extract(j.value, '$[1]')
           JOIN pages p ON p.id = c.page_id AND p.revision = c.revision
           WHERE p.deleted_at IS NULL AND p.status = 'active' AND p.kind NOT IN ('source', 'answer')
           LIMIT 40`,
        )
        .bind(JSON.stringify(cited), this.userId)
        .all<{ id: string; title: string; body: string }>();
      others.push(...results.filter((r) => !pages.some((p) => p.id === r.id)));
    }
    // What is kept of the page is held against its new parts too, though it is not new to it.
    for (const other of others) {
      const said = keys(other.body);
      const again = (parts.includes(other) ? sentencesOf(body) : fresh).find((s) =>
        said.has(normalise(s.text)),
      );
      if (again)
        return `“${again.text.slice(0, 160)}” already stands on the page “${other.title}”: a Topic page gives each subject a sentence or two of its own and leaves the rest to that page`;
    }
    return null;
  }

  /** A new revision of a page, checked and logged with an undo that puts the page back. */
  private async revise(
    page: PageRow,
    next: {
      title: string;
      summary: string;
      body: string;
      reason: string;
      cause: PageRevisionCause;
      action: string;
      summaryLine: string;
      english?: boolean;
    },
  ): Promise<PageActionResult> {
    if (next.body === page.body && next.title === page.title && next.summary === page.summary)
      return { error: "nothing changed" };
    const english = next.english ?? true;
    const { problems, sources } = await this.check(next.body, {
      english,
      style: english && page.kind !== ANSWER_KIND,
      heading: `${next.title}\n\n${next.summary}`,
      before: `${page.title}\n\n${page.summary}\n\n${page.body}`,
    });
    if (problemCount(problems)) return { error: describeProblems(problems, next.body) };
    const repeated = await this.saidElsewhere([page], next.body, page.body);
    if (repeated) return { error: repeated };
    const at = now();
    const { id: activityId, statements: log } = this.record(
      {
        action: next.action,
        targetId: page.id,
        summary: next.summaryLine,
        reason: next.reason,
        undo: [{ op: "set", table: "pages", id: page.id, values: pageState(page) }],
      },
      at,
    );
    const { statements } = await this.revisionStatements(
      page,
      { title: next.title, summary: next.summary, body: next.body, cause: next.cause, activityId },
      sources,
      at,
    );
    const changed = await this.commitRevision([...statements, ...log]);
    if (changed) return changed;
    return { ok: true, activityId, summary: next.summaryLine, pageId: page.id };
  }

  /**
   * Splits a page that grew too large or covers more than one subject: the parts become pages of
   * their own, filed under it, and the page keeps the body given. One undo removes the parts and
   * puts the page back.
   */
  async splitPage(input: {
    pageId: string;
    body: string;
    parts: { kind: string; title: string; summary: string; body: string }[];
    reason: string;
  }): Promise<PageActionResult> {
    const page = await this.pages.row(input.pageId);
    if (page?.status !== "active") return { error: "no such page" };
    if (page.kind === "source") return { error: "source pages are not split" };
    if (!input.parts.length) return { error: "give at least one part" };
    const kept = await this.check(input.body, { before: page.body });
    if (problemCount(kept.problems))
      return { error: `the page: ${describeProblems(kept.problems, input.body)}` };
    const repeated = await this.saidElsewhere([page], input.body, page.body, input.parts);
    if (repeated) return { error: `the page: ${repeated}` };
    // Two parts with one title would make the second fail its insert (#262).
    const titles = new Set(input.parts.map((p) => `${p.kind}\n${p.title.trim().toLowerCase()}`));
    if (titles.size < input.parts.length) return { error: "two parts have the same title" };
    const at = now();
    const partIds = input.parts.map(() => newId());
    // Each part's link to the page is made first, so the undo below removes it too (#262).
    const links: { id: string; statements: D1PreparedStatement[] }[] = [];
    for (const id of partIds) {
      const link = await this.linkStatements(
        id,
        page.id,
        "part_of",
        `Split out of “${page.title}”.`,
        at,
        true,
      );
      if ("error" in link) return link;
      links.push(link);
    }
    const undo: UndoStep[] = [
      { op: "set", table: "pages", id: page.id, values: pageState(page) },
      ...partIds.map((id) => ({ op: "remove" as const, table: "pages" as const, id })),
      ...links.map((l) => ({ op: "remove" as const, table: "page_links" as const, id: l.id })),
    ];
    const { id: activityId, statements: log } = this.record(
      {
        action: "split_page",
        targetId: page.id,
        summary: `Split “${page.title}” into ${input.parts.length + 1} pages`,
        reason: input.reason,
        undo,
      },
      at,
    );
    const statements: D1PreparedStatement[] = [];
    for (const [i, part] of input.parts.entries()) {
      const id = partIds[i] as string;
      if (!(await this.kindExists(part.kind)))
        return { error: `there is no page kind "${part.kind}"` };
      if (await this.titleTaken(part.kind, part.title))
        return { error: `a ${part.kind} page called “${part.title}” exists` };
      const checked = await this.check(part.body, {
        heading: `${part.title}\n\n${part.summary}`,
        before: page.body,
      });
      if (problemCount(checked.problems))
        return {
          error: `the part “${part.title}”: ${describeProblems(checked.problems, part.body)}`,
        };
      statements.push(
        ...this.insertPage(id, part.kind, part.title.trim(), part.summary, at),
        ...(
          await this.revisionStatements(
            { id, item_id: null, kind: part.kind },
            {
              title: part.title.trim(),
              summary: part.summary,
              body: part.body,
              cause: "split",
              activityId,
            },
            checked.sources,
            at,
          )
        ).statements,
      );
      statements.push(...(links[i]?.statements ?? []));
    }
    statements.push(
      ...(
        await this.revisionStatements(
          page,
          {
            title: page.title,
            summary: page.summary,
            body: input.body,
            cause: "split",
            activityId,
          },
          kept.sources,
          at,
        )
      ).statements,
    );
    const changed = await this.commitRevision([...statements, ...log]);
    if (changed) return changed;
    return {
      ok: true,
      activityId,
      summary: `Split “${page.title}”`,
      pageId: page.id,
      alsoWrote: partIds,
    };
  }

  /**
   * Merges a page into another: the kept page takes the body given, the other is retired and
   * points to it, and links to or from it move to the kept page. Undo puts both back.
   */
  async mergePages(input: {
    fromPageId: string;
    intoPageId: string;
    body: string;
    reason: string;
  }): Promise<PageActionResult> {
    if (input.fromPageId === input.intoPageId)
      return { error: "a page cannot be merged into itself" };
    const [from, into] = await Promise.all([
      this.pages.row(input.fromPageId),
      this.pages.row(input.intoPageId),
    ]);
    if (!from || !into || from.status !== "active" || into.status !== "active")
      return { error: "no such page" };
    if (from.kind === "source" || into.kind === "source")
      return { error: "source pages are not merged" };
    if (from.kind === "topic")
      return { error: "a Topic page is merged by merging its Topic (merge_topics)" };
    const checked = await this.check(input.body, { before: `${from.body}\n\n${into.body}` });
    if (problemCount(checked.problems))
      return { error: describeProblems(checked.problems, input.body) };
    const at = now();
    const { results: links } = await this.db
      .prepare(
        `SELECT id, source_page_id, target_page_id FROM page_links
         WHERE user_id = ?1 AND deleted_at IS NULL AND (source_page_id = ?2 OR target_page_id = ?2)`,
      )
      .bind(this.userId, from.id)
      .all<{ id: string; source_page_id: string; target_page_id: string }>();
    const undo: UndoStep[] = [
      { op: "set", table: "pages", id: from.id, values: pageState(from) },
      { op: "set", table: "pages", id: into.id, values: pageState(into) },
      ...links.map((l) => ({
        op: "set" as const,
        table: "page_links" as const,
        id: l.id,
        values: {
          source_page_id: l.source_page_id,
          target_page_id: l.target_page_id,
          deleted_at: null,
        },
      })),
    ];
    const { id: activityId, statements: log } = this.record(
      {
        action: "merge_pages",
        targetId: into.id,
        summary: `Merged “${from.title}” into “${into.title}”`,
        reason: input.reason,
        undo,
      },
      at,
    );
    const statements: D1PreparedStatement[] = [
      ...(
        await this.revisionStatements(
          into,
          {
            title: into.title,
            summary: into.summary,
            body: input.body,
            cause: "merge",
            activityId,
          },
          checked.sources,
          at,
        )
      ).statements,
      ...(
        await this.revisionStatements(
          from,
          {
            title: from.title,
            summary: from.summary,
            body: from.body,
            cause: "merge",
            activityId,
            status: "retired",
            mergedInto: into.id,
          },
          (
            await this.check(from.body)
          ).sources,
          at,
        )
      ).statements,
    ];
    for (const link of links) {
      const source = link.source_page_id === from.id ? into.id : link.source_page_id;
      const target = link.target_page_id === from.id ? into.id : link.target_page_id;
      // A link that would point the kept page at itself is dropped from view by moving it as is.
      if (source === target) continue;
      // The kept page may already have the same link: then the moved one is a duplicate, and it
      // is deleted instead (#262). Each change row says which happened.
      const stayed = {
        sql: "EXISTS (SELECT 1 FROM page_links WHERE id = ? AND deleted_at IS NULL AND (source_page_id = ? OR target_page_id = ?))",
        bind: [link.id, from.id, from.id],
      };
      statements.push(
        this.db
          .prepare(
            "UPDATE OR IGNORE page_links SET source_page_id = ?, target_page_id = ?, updated_at = ? WHERE user_id = ? AND id = ?",
          )
          .bind(source, target, at, this.userId, link.id),
        changeRow(
          this.db,
          this.userId,
          "page_link",
          link.id,
          { sourcePageId: source, targetPageId: target, updatedAt: at },
          "upsert",
          {
            sql: "EXISTS (SELECT 1 FROM page_links WHERE id = ? AND source_page_id = ? AND target_page_id = ?)",
            bind: [link.id, source, target],
          },
        ),
        changeRow(this.db, this.userId, "page_link", link.id, {}, "delete", stayed),
        this.db
          .prepare(
            `UPDATE page_links SET deleted_at = ?, updated_at = ?
             WHERE user_id = ? AND id = ? AND deleted_at IS NULL AND (source_page_id = ? OR target_page_id = ?)`,
          )
          .bind(at, at, this.userId, link.id, from.id, from.id),
      );
    }
    const changed = await this.commitRevision([...statements, ...log]);
    if (changed) return changed;
    return {
      ok: true,
      activityId,
      summary: `Merged “${from.title}” into “${into.title}”`,
      pageId: into.id,
    };
  }

  /** Retires a page that no longer holds up (an orphan, or a page left without evidence). */
  async retirePage(pageId: string, reason: string): Promise<PageActionResult> {
    const page = await this.pages.row(pageId);
    if (page?.status !== "active") return { error: "no such page" };
    if (page.kind === "source") return { error: "a source page goes with its item" };
    const at = now();
    const { id: activityId, statements: log } = this.record(
      {
        action: "retire_page",
        targetId: page.id,
        summary: `Retired “${page.title}”`,
        reason,
        undo: [{ op: "set", table: "pages", id: page.id, values: pageState(page) }],
      },
      at,
    );
    await this.db.batch([
      this.db
        .prepare("UPDATE pages SET status = 'retired', updated_at = ? WHERE user_id = ? AND id = ?")
        .bind(at, this.userId, page.id),
      changeRow(this.db, this.userId, "page", page.id, { status: "retired", updatedAt: at }),
      ...unindexStatements(this.db, this.userId, "page", page.id),
      ...log,
    ]);
    return { ok: true, activityId, summary: `Retired “${page.title}”`, pageId: page.id };
  }

  private async linkStatements(
    fromId: string,
    toId: string,
    relation: string,
    explanation: string,
    at: number,
    fromIsNew = false,
  ): Promise<{ id: string; statements: D1PreparedStatement[] } | { error: string }> {
    if (fromId === toId) return { error: "a page cannot link to itself" };
    const type = await this.db
      .prepare(
        `SELECT id FROM relation_types WHERE (user_id IS NULL OR user_id = ?) AND key = ? AND status = 'active'
         ORDER BY user_id IS NULL LIMIT 1`,
      )
      .bind(this.userId, relation)
      .first<{ id: string }>();
    if (!type) return { error: `there is no relation "${relation}"` };
    const pages = await this.db
      .prepare(
        `SELECT id FROM pages WHERE user_id = ? AND id IN (?, ?) AND deleted_at IS NULL AND status = 'active'`,
      )
      .bind(this.userId, fromId, toId)
      .all<{ id: string }>();
    if (pages.results.length < (fromIsNew ? 1 : 2)) return { error: "no such page" };
    const id = newId();
    return {
      id,
      statements: [
        this.db
          .prepare(
            `INSERT INTO page_links (id, user_id, source_page_id, target_page_id, relation_type_id, explanation, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(id, this.userId, fromId, toId, type.id, explanation, at, at),
        changeRow(this.db, this.userId, "page_link", id, {
          sourcePageId: fromId,
          targetPageId: toId,
          relation,
          explanation,
          createdAt: at,
        }),
      ],
    };
  }

  /** Links one page to another with a typed relation, such as part_of or made_by. */
  async linkPages(input: {
    fromPageId: string;
    toPageId: string;
    relation: string;
    explanation: string;
    reason: string;
  }): Promise<PageActionResult> {
    const existing = await this.db
      .prepare(
        `SELECT 1 FROM page_links l JOIN relation_types r ON r.id = l.relation_type_id
         WHERE l.user_id = ? AND l.source_page_id = ? AND l.target_page_id = ? AND r.key = ? AND l.deleted_at IS NULL`,
      )
      .bind(this.userId, input.fromPageId, input.toPageId, input.relation)
      .first();
    if (existing) return { error: "the pages are already linked so" };
    const at = now();
    const made = await this.linkStatements(
      input.fromPageId,
      input.toPageId,
      input.relation,
      input.explanation,
      at,
    );
    if ("error" in made) return made;
    const titles = await this.db
      .prepare("SELECT id, title FROM pages WHERE user_id = ? AND id IN (?, ?)")
      .bind(this.userId, input.fromPageId, input.toPageId)
      .all<{ id: string; title: string }>();
    const title = (id: string) => titles.results.find((t) => t.id === id)?.title ?? "a page";
    const summary = `Linked “${title(input.fromPageId)}” ${input.relation.replace(/_/g, " ")} “${title(input.toPageId)}”`;
    const { id: activityId, statements: log } = this.record(
      {
        action: "link_pages",
        targetId: input.fromPageId,
        summary,
        reason: input.reason,
        undo: [{ op: "remove", table: "page_links", id: made.id }],
      },
      at,
    );
    await this.db.batch([...made.statements, ...log]);
    return { ok: true, activityId, summary, pageId: input.fromPageId };
  }

  /** Adds a kind to the catalogue, for this library (decision 213). Undo retires it. */
  async addPageKind(input: {
    key: string;
    name: string;
    definition: string;
    reason: string;
  }): Promise<ActionResult> {
    const key = input.key.trim().toLowerCase();
    if (!/^[a-z][a-z_]{2,39}$/.test(key))
      return { error: "a kind's key is lowercase letters and underscores, 3 to 40 of them" };
    const taken = await this.db
      .prepare(
        "SELECT 1 FROM page_kinds WHERE (user_id IS NULL OR user_id = ?) AND key = ? AND deleted_at IS NULL",
      )
      .bind(this.userId, key)
      .first();
    if (taken) return { error: `the kind "${key}" exists` };
    const at = now();
    const id = newId();
    const { id: activityId, statements: log } = this.activities.record(
      {
        role: this.actor.role,
        origin: this.actor.origin,
        action: "add_page_kind",
        targetType: "page_kind",
        targetId: id,
        summary: `Added the page kind “${input.name}”`,
        reason: input.reason,
        undo: [{ op: "set", table: "page_kinds", id, values: { status: "retired" } }],
        runId: this.runId,
      },
      at,
    );
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO page_kinds (id, user_id, key, name, definition, added_by, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'librarian', 'active', ?, ?)`,
        )
        .bind(id, this.userId, key, input.name.trim(), input.definition.trim(), at, at),
      changeRow(this.db, this.userId, "page_kind", id, {
        key,
        name: input.name.trim(),
        definition: input.definition.trim(),
        addedBy: "librarian",
        status: "active",
        createdAt: at,
      }),
      ...log,
    ]);
    return { ok: true, activityId, summary: `Added the page kind “${input.name}”` };
  }
}
