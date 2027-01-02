/**
 * The agent runtime's implementation: Pi Durable hosted in a Durable Object by PiHarness from the
 * Agents SDK, one object per user (decisions 36 and 37; versions pinned in package.json). Pi owns
 * each run's transcript, tool calls, retries and crash recovery in the object's SQLite storage;
 * PiHarness wakes the object with an alarm when Pi has unfinished work, so a run cut off by an
 * eviction or a deploy resumes on its own.
 *
 * Each task gets its own Pi session, so runs do not grow one endless transcript: what the
 * Librarian remembers between runs lives in the library (Membership and the Notes to the Librarian,
 * the profile), loaded on every request. A Chat message is a run too, shown
 * the recent conversation from the stored messages (decision 268).
 */

import { DurableObject } from "cloudflare:workers";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  createRegistry,
  defineExtension,
  type Extension,
  GenerationTask,
  Harness,
  hook,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import type { Priority } from "@library/ai";
import type { Draft } from "@library/schema";
import { isRunFault, logEvent } from "@library/schema/logs";
import { PiHarness } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";
import { type Asker, Chat } from "../chat";
import { UNANSWERED } from "../encyclopedia/ask";
import { Comments } from "../encyclopedia/comments";
import { giveBackUnfinishedStyle, givePendingBack } from "../encyclopedia/pending";
import { scoreRun } from "../encyclopedia/scores";
import { Ledger } from "../ledger";
import { OwnerMemories } from "../memories";
import { registerOf } from "../store/database";
import { closed, MOVING } from "../store/moving";
import { libraryOf } from "../store/remote";
import { newId, now } from "../util";
import { LiveAnswers } from "./answering";
import { cardTools, instructionOf } from "./cards";
import { encyclopediaTools } from "./encyclopedia";
import { oneAtATime, questionOnly } from "./gate";
import {
  type Answering,
  agentHost,
  MAX_TURNS,
  type RunKind,
  type RunSubject,
  type TaskHost,
} from "./host";
import { agentModels, meter, traced } from "./metering";
import { withOutputLimit } from "./output-limit";
import {
  contextSections,
  LIBRARIAN_INSTRUCTIONS,
  OWNER_INSTRUCTIONS,
  todaySection,
} from "./prompts";
import {
  GROUNDING_INSTRUCTIONS,
  groundingTools,
  PUBLICIST_INSTRUCTIONS,
  publicistSections,
  publicistTools,
} from "./publicist";
import { migrateRunNotes, noteShown, shownAddresses, storedRunNotes } from "./run-notes";
import { type AgentTask, type RunReceipt, storeFlag } from "./runtime";
import {
  type Asked,
  answerChat,
  answerOf,
  chatFailure,
  type OutsideAnswer,
  startAsk,
  streamAnswer,
  writeAnswer,
} from "./tasks/chat";
import { answerComment, compile, upkeep, upkeepAgain } from "./tasks/encyclopedia";
import {
  discover,
  feedsAgain,
  followReferences,
  markEntries,
  readPeriodicals,
  type Taken,
} from "./tasks/feeds";
import { type ReviewRecord, review, reviewAgain } from "./tasks/insights";
import { draft, ground, pitches, pitchesAgain } from "./tasks/publicist";
import { librarianTools } from "./tools";

const NoArgs = obj({});
const compileText = (text: string, isError = false) => ({
  output: [{ type: "text" as const, text }],
  ...(isError ? { isError } : {}),
});

/** How long a scored run's row is kept: its operation id answers a repeat until then (#257). */
export const KEEP_RUNS_DAYS = 90;
/** How long the record of a day's review is kept, so a repeated cron call does not review again. */
export const KEEP_REVIEWS_DAYS = 30;
const DAY = 24 * 3600_000;

/**
 * Each kind of run and the budget priority of its model calls (decision 125). Pitching and its
 * check are discovery, so they stop at 80%; a draft the owner asked for is standard.
 */
const PRIORITY: Record<string, Priority> = {
  insights: "optional",
  periodicals: "optional",
  discover: "optional",
  references: "optional",
  // Chat, including an outside assistant's question, is standard (decision 159, issue #49).
  chat: "standard",
  pitches: "optional",
  grounding: "optional",
  draft: "standard",
  // Writing pages waits at 100% (decision 230); upkeep is optional, like discovery.
  compile: "standard",
  comment: "standard",
  upkeep: "optional",
};

/** Runs that answer the owner's own words, which get the owner memory section and tools. */
const OWNER_RUNS = new Set<RunKind>(["chat", "comment"]);
const OWNER_TOOLS = new Set(["remember_about_owner", "complete_task"]);
/**
 * The runs of the schedule that are made once in their period, and are started once more when they
 * failed for a reason that can pass (decision 1811). A compile is asked for every minute there is
 * something to take in, and a pitch's check has tries of its own.
 */
const SCHEDULED = new Set<RunKind>(["insights", "periodicals", "discover", "upkeep", "pitches"]);
/** What stands behind the operation id of a run that gave it up, before the run's own id. */
const GIVEN_UP = { failed: ":failed:", again: ":again:" } as const;
/** The operation id a run was submitted under. */
const submittedAs = (operationId: string, runId: string): string =>
  Object.values(GIVEN_UP).reduce(
    (id, mark) => (id.endsWith(mark + runId) ? id.slice(0, -(mark + runId).length) : id),
    operationId,
  );

/** The role whose instructions and tools a run uses (decision 45: two roles on one runtime). */
const ROLE_OF: Record<RunKind, "librarian" | "publicist" | "grounding"> = {
  insights: "librarian",
  periodicals: "librarian",
  discover: "librarian",
  references: "librarian",
  chat: "librarian",
  pitches: "publicist",
  draft: "publicist",
  grounding: "grounding",
  compile: "librarian",
  upkeep: "librarian",
  comment: "librarian",
};

interface RunRow {
  id: string;
  operation_id: string;
  session: string;
  kind: RunKind;
  priority: Priority;
  highlight_id: string | null;
  pitch_id: string | null;
  comment_id: string | null;
  chat_message_id: string | null;
}

/** Creates the run table, and adds the columns later milestones need to an older one. */
export function migrateRuns(sql: SqlStorage): void {
  sql.exec(
    `CREATE TABLE IF NOT EXISTS librarian_runs (
       id TEXT PRIMARY KEY, operation_id TEXT NOT NULL UNIQUE, session TEXT NOT NULL,
       kind TEXT NOT NULL, priority TEXT NOT NULL, highlight_id TEXT, created_at INTEGER NOT NULL)`,
  );
  // Milestone 9: runs about a pitch (the grounding check, a draft) remember which one.
  const columns = sql
    .exec<{ name: string }>("SELECT name FROM pragma_table_info('librarian_runs')")
    .toArray()
    .map((c) => c.name);
  if (!columns.includes("pitch_id"))
    sql.exec("ALTER TABLE librarian_runs ADD COLUMN pitch_id TEXT");
  // Milestone 12: a run answering a comment remembers which one.
  if (!columns.includes("comment_id"))
    sql.exec("ALTER TABLE librarian_runs ADD COLUMN comment_id TEXT");
  // Milestone 13: a Chat run remembers the answer it writes.
  if (!columns.includes("chat_message_id"))
    sql.exec("ALTER TABLE librarian_runs ADD COLUMN chat_message_id TEXT");
  // Milestone 17: what each run cost, added up call by call, and when it was scored.
  for (const [name, type] of [
    ["model", "TEXT"],
    ["items", "INTEGER NOT NULL DEFAULT 0"],
    ["model_calls", "INTEGER NOT NULL DEFAULT 0"],
    ["input_units", "INTEGER NOT NULL DEFAULT 0"],
    ["output_units", "INTEGER NOT NULL DEFAULT 0"],
    ["cost_micro_eur", "INTEGER NOT NULL DEFAULT 0"],
    ["scored_at", "INTEGER"],
    // Issue #142: a reply cut off at the output limit, and the material a compile run took in.
    ["cut_off", "INTEGER NOT NULL DEFAULT 0"],
    ["pending", "TEXT"],
    // Decision 1590: the part of the input read from the provider's prompt cache, and written to it.
    ["cache_read_units", "INTEGER NOT NULL DEFAULT 0"],
    ["cache_write_units", "INTEGER NOT NULL DEFAULT 0"],
  ] as const)
    if (!columns.includes(name)) sql.exec(`ALTER TABLE librarian_runs ADD COLUMN ${name} ${type}`);
  // Runs from before milestone 17 were never metered: mark them scored, or they would be scored
  // as free runs that finished now.
  if (!columns.includes("scored_at"))
    sql.exec("UPDATE librarian_runs SET scored_at = created_at WHERE scored_at IS NULL");
}

/**
 * What several sections show of one read (#993). Pi renders the sections of a request one after
 * another: the first reads, and the others show what it read.
 */
function oncePerRequest<T>(read: (input: { conversationId: unknown }) => Promise<T>) {
  const last = new Map<string, Promise<T>>();
  return {
    first(input: { conversationId: unknown }): Promise<T> {
      const reading = read(input);
      // A read that fails is told to the section that waits for it.
      reading.catch(() => {});
      // One request's read is kept until the next: of the runs under way, and of no more.
      if (last.size >= 20) last.clear();
      last.set(String(input.conversationId), reading);
      return reading;
    },
    same(input: { conversationId: unknown }): Promise<T> {
      return last.get(String(input.conversationId)) ?? this.first(input);
    },
  };
}

/**
 * Says in the log that a run failed through a fault of ours, for the keeper to count (decision
 * 1810): its kind and the runtime's name for why, and never the error's own words.
 */
function runFault(kind: RunKind, reason: string): void {
  logEvent({
    message: `A run failed through a fault of ours (${kind}: ${reason})`,
    "event.name": "run.failed",
    run: kind,
    reason,
  });
}

export class Librarian extends DurableObject<Env> {
  private readonly registry = createRegistry();
  private extensions: Record<
    "metering" | "librarian" | "owner" | "publicist" | "grounding" | "today",
    Extension
  > | null = null;
  private readonly models = agentModels(() => this.env);

  readonly harness = new PiHarness({
    agentName: "librarian",
    harness: async ({ storage, context, instrument }) => {
      const models = createModels();
      models.setProvider(withOutputLimit((await this.models()).provider));
      // A run that goes on after this object woke by itself uses its tools at once.
      await this.placed();
      this.installExtension();
      return Harness.open(storage, instrument({ models, registry: this.registry }), context);
    },
    defaults: { maxTurns: MAX_TURNS },
  });

  readonly lifecycle = Lifecycle.install(this).use(this.harness);

  /** When this object woke: runs created since are watched by their own wait. */
  private wokeAt = now();
  /** What the stream of each Chat answer and the end of its turns tell each other. */
  private readonly answering: Answering = {
    live: new LiveAnswers(),
    toolTurnsEnded: new Map(),
    partialWrites: new Map(),
  };

  /** What the task of every kind of run is handed. */
  private readonly tasks: TaskHost = {
    env: () => this.hostEnv(),
    userId: () => this.userId(),
    kv: this.ctx.storage.kv,
    waitUntil: (work) => this.ctx.waitUntil(work),
    harness: this.harness,
    answering: this.answering,
    admits: (kind) => this.admits(kind),
    submittedFor: (operationId) => this.submittedFor(operationId),
    submit: (...run) => this.submit(...run),
    sessionOf: (runId) => this.sessionOf(runId),
    notes: storedRunNotes(this.ctx.storage.sql),
    settled: (runId) => this.settle(runId),
  };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // In one transaction, so an eviction cannot leave a column added without its backfill.
    ctx.storage.transactionSync(() => {
      migrateRuns(ctx.storage.sql);
      migrateRunNotes(ctx.storage.sql);
    });
    // An object that wakes by itself (an alarm, a run whose end it watches) asks its member's
    // place before anything else runs. If the register does not answer, the place stays unknown:
    // what needs it asks again (`placed`), and fails rather than work in the wrong place.
    const known = ctx.storage.kv.get<string>("userId");
    if (known) ctx.blockConcurrencyWhile(() => this.place(known).catch(() => {}));
    // After the constructor, when the harness can be asked.
    ctx.waitUntil(Promise.resolve().then(() => this.watchUnfinished()));
  }

  /**
   * Whether the member's library is in their own store (decision 998), as the register said when
   * this object was last asked for something. Not known until the register has answered: work
   * done on a guess would read an empty library, or write into the wrong place. The mover (#560)
   * ends this object when it turns the flag, so it changes under a living object only where a
   * test turns it.
   */
  private own: boolean | undefined;

  /** The library is being copied into its store (#560): it is read, and nothing is begun. */
  private moving = false;

  /** The bindings as the Worker has them, or a test's replacements: `DB` is the register. */
  private sharedEnv(): Env {
    return { ...this.env, ...agentHost.env } as Env;
  }

  /**
   * The bindings a run and its tools use, as a stage of the queue is given them (`memberEnv`):
   * `DB` is the member's library wherever it lives, and code that needs the register asks
   * `registerOf(env.DB)`.
   */
  private hostEnv(): Env {
    const env = this.sharedEnv();
    if (this.own === undefined) throw new Error("the Librarian was not told where the library is");
    if (this.moving) return { ...env, DB: closed(env.DB) } as Env;
    if (!this.own) return env;
    const member = this.userId();
    return { ...env, DB: libraryOf(env, member, "own"), REGISTER: env.DB, MEMBER: member } as Env;
  }

  /**
   * Asks the register where the member's library lives, before anything is done for them. A
   * question that fails fails the work that asked, and changes nothing: a run already under way
   * keeps the place it was started with, and an object that has not heard yet still does not
   * know.
   */
  private async place(userId: string): Promise<void> {
    const flag = await storeFlag(this.sharedEnv().DB, userId);
    this.own = flag === "own";
    this.moving = flag === "moving";
  }

  /** The place, asked now if this object woke by itself and has not heard it yet. */
  private async placed(): Promise<void> {
    // A library that has moved stays where it is. One in the database may be on its way (#560),
    // so that is asked each time.
    if (this.own === true) return;
    // An object nobody has asked anything of has no member, and nothing to do for one.
    const known = this.ctx.storage.kv.get<string>("userId");
    if (known) await this.place(known);
  }

  /** The user this object belongs to (objects are named by user id). */
  private userId(): string {
    const id = this.ctx.storage.kv.get<string>("userId");
    if (!id) throw new Error("the Librarian has no user yet");
    return id;
  }

  private remember(userId: string): void {
    const known = this.ctx.storage.kv.get<string>("userId");
    if (known && known !== userId) throw new Error("this Librarian belongs to another user");
    if (!known) this.ctx.storage.kv.put("userId", userId);
  }

  /**
   * For the mover (#560): hears that the library is on its way, so that nothing more is begun
   * and what a run under way writes is refused, and says whether nothing is under way.
   */
  async quiet(userId: string): Promise<boolean> {
    const known = this.ctx.storage.kv.get<string>("userId");
    if (known && known !== userId) return true;
    await this.place(userId);
    return this.flights.size === 0;
  }

  /**
   * The library has moved into its member's store, where another object is its Librarian
   * (decision 1006): this one, which worked on the database, forgets its runs and sessions. It
   * asks the register for itself, so it is ended only for a library that did move.
   */
  async moved(userId: string): Promise<boolean> {
    const env = this.sharedEnv();
    // Where there are no jurisdictions (the local runtime) the member's Librarian is this very
    // object, before the move and after it (`librarianOf`), and goes on as it is.
    if (env.ENVIRONMENT === "local") return false;
    if ((await storeFlag(env.DB, userId)) !== "own") return false;
    const known = this.ctx.storage.kv.get<string>("userId");
    if (known && known !== userId) return false;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.own = undefined;
    this.moving = false;
    return true;
  }

  /**
   * Deletes everything this object holds: its runs, their notes, the agent's sessions and its
   * alarm. For an account that is being deleted for good (`account-removal.ts`), and only that:
   * the database says whether the account's time to undo has passed, not the caller. False: it
   * has not, and nothing was deleted.
   */
  async forget(userId: string): Promise<boolean> {
    const due = await this.sharedEnv()
      .DB.prepare(
        "SELECT 1 AS due FROM users WHERE id = ? AND removal_at IS NOT NULL AND removal_at <= ?",
      )
      .bind(userId, now())
      .first<{ due: number }>();
    if (!due) return false;
    const known = this.ctx.storage.kv.get<string>("userId");
    if (known && known !== userId) return false;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    return true;
  }

  private runFor(session: string): RunRow | null {
    const rows = this.ctx.storage.sql
      .exec<Record<string, string | null>>(
        "SELECT id, operation_id, session, kind, priority, highlight_id, pitch_id, comment_id, chat_message_id FROM librarian_runs WHERE session = ?",
        session,
      )
      .toArray();
    return (rows[0] as unknown as RunRow) ?? null;
  }

  /**
   * `compile_now`, for a Chat run answering the owner (issue #144): pages are written from new
   * material by the compile run, not in Chat, so when the owner asks for the Encyclopedia to be
   * written the Chat run starts that run now instead of writing pages itself.
   */
  private compileNowTool(runOf: (session: string) => { id: string; kind: string } | null) {
    const tool: ToolRegistration<typeof NoArgs> = {
      name: "compile_now",
      description:
        "Start the Encyclopedia's compile run now, which writes and updates pages from the new material in the library (it otherwise starts on its own about 10 minutes after the last change). Only in Chat, when the owner asks for pages to be written or brought up to date. Returns whether a run started or there was nothing new to take in.",
      parameters: NoArgs,
      execute: async (_args, api) => {
        const run = runOf(String(api.conversationId));
        if (run?.kind !== "chat")
          return compileText("Not done: compile_now is only for a Chat answer to the owner.", true);
        const receipt = await compile(this.tasks, `compile:chat:${run.id}`);
        if (receipt.status === "submitted")
          return compileText(
            "Done: a compile run started. Tell the owner the pages it writes appear in the Encyclopedia when it ends, in a few minutes.",
          );
        return compileText(`Not started: ${receipt.reason ?? receipt.status}.`);
      },
    };
    return tool;
  }

  /**
   * The roles' extensions: the Librarian's, the Publicist's and the Librarian's grounding check,
   * each with its instructions, the context loaded on every request and its tools, and one that
   * meters every model call. Each run selects the metering extension and its role's.
   */
  private installExtension(): NonNullable<typeof this.extensions> {
    if (this.extensions) return this.extensions;
    const db = () => this.hostEnv().DB;
    // What the owner set and wrote for the Librarian goes into its own runs and the owner's, and
    // not into one that answers an outside assistant (decisions 325 and 1592).
    const sections = async (input: { conversationId: unknown }) => {
      const run = toolHost.run(String(input.conversationId));
      if (
        run &&
        OWNER_RUNS.has(run.kind) &&
        (await instructionOf(db(), this.userId(), run))?.author !== "owner"
      )
        return null;
      return contextSections(db(), this.userId());
    };
    const context = oncePerRequest(sections);
    const publicist = oncePerRequest(() => publicistSections(db(), this.userId()));
    const runOf = (session: string) => {
      const run = this.runFor(session);
      return run
        ? {
            id: run.id,
            kind: run.kind,
            highlightId: run.highlight_id,
            pitchId: run.pitch_id,
            commentId: run.comment_id,
            chatMessageId: run.chat_message_id,
          }
        : null;
    };
    const host = {
      env: () => this.hostEnv(),
      userId: () => this.userId(),
      run: runOf,
      notes: storedRunNotes(this.ctx.storage.sql),
    };
    // A run is told the same from its first request to its last (decision 1993): a model that thinks
    // refuses its own earlier thoughts once what stands before them has changed. What a tool
    // changes on the way is in the tool's answer.
    const settled = <I extends { conversationId: unknown }>(section: {
      key: string;
      render: (input: I) => string | undefined | Promise<string | undefined>;
    }) => ({
      key: section.key,
      render: async (input: I): Promise<string | undefined> => {
        const run = runOf(String(input.conversationId));
        if (!run) return section.render(input);
        const [told] = host.notes.all(run.id, `section:${section.key}`);
        if (told !== undefined) return JSON.parse(told) ?? undefined;
        const text = await section.render(input);
        host.notes.add(run.id, `section:${section.key}`, [JSON.stringify(text ?? null)]);
        return text;
      },
    });
    const role = { key: "librarian_role", render: () => LIBRARIAN_INSTRUCTIONS, tag: false };
    const toolHost = {
      ...host,
      run: (session: string) => {
        const run = runOf(session);
        return run ? { ...run, kind: run.kind as never } : null;
      },
    };
    // An outside assistant's Chat question may only read (decision 221; gate.ts).
    // Tools that write run one at a time within a turn (issue #258; gate.ts).
    const librarianToolset = questionOnly(
      toolHost,
      oneAtATime([
        ...librarianTools(toolHost),
        ...encyclopediaTools(toolHost),
        ...cardTools(toolHost),
      ]),
    );
    this.extensions = {
      metering: defineExtension({
        name: "metering",
        hooks: [
          hook(GenerationTask, {
            // Every agent model call is metered into the user's ledger (decision 125).
            afterResponse: async (message: AssistantMessage, api) => {
              const run = this.runFor(String(api.conversationId));
              await this.meter(message, run);
              // A run whose last reply was cut off at the output limit (issue #142) is not trusted
              // to have done its work, so a compile run gives its material back when it ends. A
              // later reply that ends normally clears it: the run went on after the cut.
              if (run)
                this.ctx.storage.sql.exec(
                  "UPDATE librarian_runs SET cut_off = ? WHERE id = ?",
                  message.stopReason === "length" ? 1 : 0,
                  run.id,
                );
              // A Chat answer is written as the run goes, so it streams and survives a reload.
              if (run?.kind === "chat" && run.chat_message_id)
                await writeAnswer(this.tasks, run.id, run.chat_message_id, message);
            },
          }),
        ],
      }),
      librarian: defineExtension({
        name: "librarian",
        sections: [
          role,
          settled({
            key: "membership",
            render: async (input) => (await context.first(input))?.membership,
          }),
          settled({
            key: "notes_to_the_librarian",
            render: async (input) => (await context.same(input))?.notes,
          }),
          settled({
            key: "interest_profile",
            render: async (input) => (await context.same(input))?.profile,
          }),
        ],
        tools: librarianToolset.filter((t) => !OWNER_TOOLS.has(t.name)),
      }),
      // What the owner said about themselves (decision 325): only on runs that answer the owner's
      // own words, so compile and upkeep runs pay nothing for it and it never feeds a page.
      owner: defineExtension({
        name: "owner",
        sections: [
          settled({
            key: "about_the_owner",
            render: async () =>
              `${OWNER_INSTRUCTIONS}\n\n${await new OwnerMemories(db(), this.userId()).promptSection()}`,
          }),
        ],
        tools: [
          ...librarianToolset.filter((t) => OWNER_TOOLS.has(t.name)),
          ...oneAtATime([this.compileNowTool(runOf)]),
        ],
      }),
      publicist: defineExtension({
        name: "publicist",
        sections: [
          { key: "publicist_role", render: () => PUBLICIST_INSTRUCTIONS, tag: false },
          settled({
            key: "publicist_membership",
            render: async (i) => (await publicist.first(i)).settings,
          }),
          settled({
            key: "published_topics",
            render: async (i) => (await publicist.same(i)).published,
          }),
          settled({
            key: "pitched_topics",
            render: async (i) => (await publicist.same(i)).pitched,
          }),
        ],
        tools: publicistTools(host),
      }),
      grounding: defineExtension({
        name: "grounding",
        sections: [
          role,
          { key: "grounding_check", render: () => GROUNDING_INSTRUCTIONS, tag: false },
        ],
        tools: groundingTools(host),
      }),
      today: defineExtension({
        name: "today",
        sections: [settled({ key: "today", render: () => todaySection(now()) })],
      }),
    };
    for (const extension of Object.values(this.extensions)) this.registry.install(extension);
    return this.extensions;
  }

  private async meter(message: AssistantMessage, run: RunRow | null): Promise<void> {
    await this.placed();
    await meter(
      { env: () => this.hostEnv(), userId: () => this.userId(), sql: this.ctx.storage.sql },
      message,
      run,
    );
  }

  /**
   * Scores a run once it has ended (decision 322): its cost and how its pages rest on the library,
   * written to `run_scores` and to the trace. Called when the run settles; a second call does
   * nothing.
   */
  private finishRun(runId: string, status: string, reason?: string, text?: string): Promise<void> {
    // The run's end is seen twice (when it settles and by whoever waits on it): score it once.
    let scoring = this.scoring.get(runId);
    if (!scoring) {
      scoring = (async () => {
        // A Chat answer that could not be settled keeps the run unscored, so `scoreFinished`
        // settles it again later: the error goes to the callers, who log it.
        await this.settleChat(runId, status, reason, text);
        await this.settleComment(runId, status, reason, text).catch((error) =>
          console.error("closing a comment a run left open failed", runId, error),
        );
        // Giving back is best effort: a failure is logged and never keeps the run from its score.
        await this.givePendingBack(runId, status, reason).catch((error) =>
          console.error("giving back a run's material failed", runId, error),
        );
        const scored = await this.scoreRun(runId, status, reason);
        if (scored && status !== "done" && isRunFault(reason)) {
          runFault(scored.kind, reason);
          await this.tryAgain(runId, reason).catch((error) =>
            console.error("a failed run could not be made due again", runId, error),
          );
        }
        // What the run's tools counted is not needed once it has ended (issue #257).
        this.ctx.storage.sql.exec("DELETE FROM librarian_run_notes WHERE run_id = ?", runId);
      })().finally(() => this.scoring.delete(runId));
      this.scoring.set(runId, scoring);
    }
    return scoring;
  }

  private readonly scoring = new Map<string, Promise<void>>();

  /**
   * A Chat run that has ended leaves its answer done or failed, never still being written (issue
   * #259): its final words, if the hook did not write them already, or the reason it has none. Also
   * when the run's end is seen only by `scoreFinished`, after an eviction.
   */
  private async settleChat(
    runId: string,
    status: string,
    reason?: string,
    text?: string,
  ): Promise<void> {
    const row = this.ctx.storage.sql
      .exec<{ chat_message_id: string | null; cut_off: number }>(
        "SELECT chat_message_id, cut_off FROM librarian_runs WHERE id = ? AND scored_at IS NULL",
        runId,
      )
      .toArray()[0];
    if (!row?.chat_message_id) return;
    const chat = new Chat(this.hostEnv().DB, this.userId());
    try {
      if (status === "done" && text)
        return await chat.finish(row.chat_message_id, text, {
          cut: row.cut_off === 1,
          found: shownAddresses(this.tasks.notes, runId),
        });
      // Nothing was said where an answer was due: the model thought until its limit, say.
      if (status === "done") runFault("chat", "no_answer");
      else console.warn("a Chat answer's run ended without an answer", { runId, reason });
      // A no-op when the answer was written as the run went (`Chat.fail` leaves a done one alone).
      await chat.fail(row.chat_message_id, chatFailure(reason ? { reason } : {}));
    } finally {
      // Whoever follows the answer reads how it ended.
      this.answering.live.end(row.chat_message_id);
    }
  }

  /**
   * A run of the schedule that failed for a reason that can pass gives its operation up, once in
   * its period, and its account is made due: the next tick starts one more (decision 1811). A
   * second one that fails keeps the operation, and the period goes without.
   */
  private async tryAgain(runId: string, reason: string): Promise<void> {
    // A model that is not set up under its name is not there at the next tick either.
    if (reason === "no_model") return;
    const sql = this.ctx.storage.sql;
    const row = sql
      .exec<{ kind: RunKind; operation_id: string; pending: string | null }>(
        "SELECT kind, operation_id, pending FROM librarian_runs WHERE id = ?",
        runId,
      )
      .toArray()[0];
    if (!row || !SCHEDULED.has(row.kind)) return;
    const given = row.operation_id + GIVEN_UP.again;
    const before = sql
      .exec(
        "SELECT 1 FROM librarian_runs WHERE substr(operation_id, 1, ?) = ?",
        given.length,
        given,
      )
      .toArray();
    if (before.length) return;
    sql.exec("UPDATE librarian_runs SET operation_id = ? WHERE id = ?", given + runId, runId);
    if (row.kind === "insights" || row.kind === "discover")
      await reviewAgain(this.tasks, row.pending);
    if (row.kind === "upkeep") await upkeepAgain(this.tasks, row.pending);
    if (row.kind === "pitches") await pitchesAgain(this.tasks, row.pending);
    // Its entries are unread again already, and have waited long enough to be read.
    if (row.kind === "periodicals") await feedsAgain(this.tasks);
  }

  /**
   * A comment run that has ended leaves its comment answered (decision 1836): one that ran to its end,
   * or out of its rounds of steps, without `answer_comment` would do the same again, so its last
   * words, or that it did not manage, go into the thread. A run that broke is asked for again by
   * the schedule (`askAgain`).
   */
  private async settleComment(
    runId: string,
    status: string,
    reason?: string,
    text?: string,
  ): Promise<void> {
    const row = this.ctx.storage.sql
      .exec<{ kind: string; comment_id: string | null; created_at: number }>(
        "SELECT kind, comment_id, created_at FROM librarian_runs WHERE id = ? AND scored_at IS NULL",
        runId,
      )
      .toArray()[0];
    if (row?.kind !== "comment" || !row.comment_id) return;
    if (status !== "done" && reason !== "turn_limit") return;
    const said = text?.trim() ?? "";
    await new Comments(this.hostEnv().DB, this.userId()).closeUnanswered(
      row.comment_id,
      row.created_at,
      // "Done." is no answer to read.
      status === "done" && said.length >= 20 ? said.slice(0, 2000) : UNANSWERED,
    );
  }

  /** Work in flight by key, so calls for one key run one after another (`serially`). */
  private readonly flights = new Map<string, Promise<unknown>>();

  /**
   * Runs `work` after any work in flight for the same key in this object has ended (issue #257).
   * A Durable Object lets other requests in while one awaits D1, a model or a session, so two
   * calls with one operation id, or two compiles, would otherwise interleave.
   */
  private serially<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.flights.get(key) ?? Promise.resolve();
    const mine = before.then(work);
    const settled = mine.then(
      () => {},
      () => {},
    );
    this.flights.set(key, settled);
    void settled.then(() => {
      if (this.flights.get(key) === settled) this.flights.delete(key);
    });
    return mine;
  }

  /**
   * Removes what old runs left in the object's storage (issue #257): runs scored more than
   * `KEEP_RUNS_DAYS` ago, the notes of runs that are gone, and the daily review's records after
   * `KEEP_REVIEWS_DAYS`. Pi keeps each run's session: it has no way to remove one yet, and its
   * tables are not ours to change (decision 735; a test in `librarian-races.test.ts` fails
   * on the upgrade that brings one).
   */
  pruneRuns(at = now()): void {
    const sql = this.ctx.storage.sql;
    sql.exec(
      "DELETE FROM librarian_runs WHERE scored_at IS NOT NULL AND created_at < ?",
      at - KEEP_RUNS_DAYS * DAY,
    );
    sql.exec(
      "DELETE FROM librarian_run_notes WHERE run_id NOT IN (SELECT id FROM librarian_runs WHERE scored_at IS NULL)",
    );
    const kv = this.ctx.storage.kv;
    for (const [key, value] of kv.list<ReviewRecord | string>({ prefix: "review:" })) {
      // A record from before the time was kept starts its count now.
      if (typeof value === "string") kv.put(key, { runId: value, at });
      else if (value.at < at - KEEP_REVIEWS_DAYS * DAY) kv.delete(key);
    }
  }

  /**
   * A compile run that did not end done, or whose reply was cut off at the output limit, gives
   * back the material it took in, so the next compile run takes it in again (issue #142). Marks
   * set again since the run took them are left as they are. A feeds run that failed through a
   * fault of ours gives back the entries it marked read; one that ran out of turns judged them.
   */
  private async givePendingBack(runId: string, status: string, reason?: string): Promise<void> {
    const row = this.ctx.storage.sql
      .exec<{ kind: string; cut_off: number; pending: string | null; scored_at: number | null }>(
        "SELECT kind, cut_off, pending, scored_at FROM librarian_runs WHERE id = ?",
        runId,
      )
      .toArray()[0];
    if (!row || row.scored_at || !row.pending) return;
    if (row.kind !== "compile" && row.kind !== "periodicals") return;
    const { ids, at } = JSON.parse(row.pending) as Taken;
    if (row.kind === "periodicals") {
      if (status !== "done" && isRunFault(reason))
        await markEntries(this.hostEnv().DB, this.userId(), ids, at, "unread");
      return;
    }
    if (status === "done" && !row.cut_off) {
      // A house-style rewrite that left the page talking about the library comes back.
      const pages = await giveBackUnfinishedStyle(this.hostEnv().DB, this.userId(), ids, at);
      if (pages.length) console.warn("house-style rewrites left unfinished", { runId, pages });
      return;
    }
    const result = await givePendingBack(this.hostEnv().DB, this.userId(), ids, at);
    console.warn("a compile run gave its material back", {
      runId,
      status,
      cutOff: row.cut_off,
      ...result,
    });
  }

  /**
   * Scores every run that has ended without being scored: the fallback when the wait that scores
   * a run as it ends was lost to an eviction or a deploy. Called whenever a run starts.
   */
  async scoreFinished(): Promise<number> {
    await this.placed();
    this.pruneRuns();
    // Runs this object started since it woke are watched by their own wait (`submit`), and one
    // may not have reached its session yet: only runs from before it woke need the fallback.
    const rows = this.ctx.storage.sql
      .exec<{ id: string; session: string; operation_id: string }>(
        "SELECT id, session, operation_id FROM librarian_runs WHERE scored_at IS NULL AND created_at < ? ORDER BY created_at LIMIT 200",
        this.wokeAt,
      )
      .toArray();
    let scored = 0;
    // At most 20 a call; a run still busy is passed over, so it never holds back the ones after it.
    for (const row of rows) {
      if (scored >= 20) break;
      let end: { status: string; reason?: string; text?: string };
      try {
        const session = this.harness.session(row.session);
        if (await session.busy()) continue;
        end = await session.wait(row.operation_id);
      } catch (error) {
        // A run whose session cannot be read is given up on: marked scored without a score, so
        // it is not picked again and does not hold back the ones after it.
        console.warn("could not read run", row.id, error);
        this.ctx.storage.sql.exec(
          "UPDATE librarian_runs SET scored_at = ? WHERE id = ? AND scored_at IS NULL",
          now(),
          row.id,
        );
        continue;
      }
      try {
        await this.finishRun(row.id, end.status, end.reason, end.text);
        scored++;
      } catch (error) {
        // Writing the score failed (D1 busy, say): it stays unscored and is tried again later.
        console.warn("could not score run", row.id, error);
      }
    }
    return scored;
  }

  /**
   * Waits again for the runs whose wait was lost when this object was evicted. Pi goes on with
   * such a run by itself; without this nobody would see it end until the member's next run starts,
   * and a compile run that failed would keep its material, or a Chat answer stay unwritten, until
   * then (decision 1083).
   */
  private async watchUnfinished(): Promise<void> {
    await this.placed();
    const rows = this.ctx.storage.sql
      .exec<{
        id: string;
        session: string;
        operation_id: string;
        chat_message_id: string | null;
      }>(
        "SELECT id, session, operation_id, chat_message_id FROM librarian_runs WHERE scored_at IS NULL AND created_at < ? ORDER BY created_at DESC LIMIT 20",
        this.wokeAt,
      )
      .toArray();
    await Promise.all(
      rows.map(async (row) => {
        // Whoever follows the answer is given it from here again.
        if (row.chat_message_id)
          this.ctx.waitUntil(
            streamAnswer(this.tasks, row.session, row.operation_id, row.chat_message_id),
          );
        try {
          const end = await this.harness.session(row.session).wait(row.operation_id);
          await this.finishRun(row.id, end.status, end.reason, end.text);
        } catch (error) {
          // Left for `scoreFinished`, which also gives up on a run that cannot be read.
          console.warn("could not see a run end", row.id, error);
        }
      }),
    );
  }

  /** Writes a run's score, and gives its kind; null when it was scored before. */
  private async scoreRun(
    runId: string,
    status: string,
    reason?: string,
  ): Promise<{ kind: RunKind } | null> {
    const row = this.ctx.storage.sql
      .exec<{
        kind: RunKind;
        model: string | null;
        items: number;
        model_calls: number;
        input_units: number;
        cache_read_units: number;
        cache_write_units: number;
        output_units: number;
        cost_micro_eur: number;
        created_at: number;
        scored_at: number | null;
      }>(
        "SELECT kind, model, items, model_calls, input_units, cache_read_units, cache_write_units, output_units, cost_micro_eur, created_at, scored_at FROM librarian_runs WHERE id = ?",
        runId,
      )
      .toArray()[0];
    if (!row || row.scored_at) return null;
    const env = this.hostEnv();
    const userId = this.userId();
    const scores = await scoreRun(
      env.DB,
      userId,
      runId,
      {
        modelCalls: row.model_calls,
        inputUnits: row.input_units,
        cacheReadUnits: row.cache_read_units,
        cacheWriteUnits: row.cache_write_units,
        outputUnits: row.output_units,
        costMicroEur: row.cost_micro_eur,
      },
      row.items,
    );
    await registerOf(env.DB)
      .prepare(
        `INSERT OR REPLACE INTO run_scores (run_id, user_id, kind, status, model, started_at, finished_at, model_calls, input_units, cache_read_units, cache_write_units, output_units, cost_micro_eur, items, revisions, pages, sentences, support, unsupported, churn, contradictions)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        runId,
        userId,
        row.kind,
        status,
        row.model,
        row.created_at,
        now(),
        scores.modelCalls,
        scores.inputUnits,
        scores.cacheReadUnits,
        scores.cacheWriteUnits,
        scores.outputUnits,
        scores.costMicroEur,
        scores.items,
        scores.revisions,
        scores.pages,
        scores.sentences,
        scores.support,
        scores.unsupported,
        scores.churn,
        scores.contradictions,
      )
      .run();
    this.ctx.storage.sql.exec("UPDATE librarian_runs SET scored_at = ? WHERE id = ?", now(), runId);
    traced("librarian.run", {
      "librarian.run_id": runId,
      "librarian.run_kind": row.kind,
      "librarian.status": status,
      "librarian.reason": reason,
      "gen_ai.request.model": row.model ?? undefined,
      "library.model_calls": scores.modelCalls,
      "gen_ai.usage.input_tokens": scores.inputUnits,
      "gen_ai.usage.cache_read.input_tokens": scores.cacheReadUnits,
      "gen_ai.usage.cache_creation.input_tokens": scores.cacheWriteUnits,
      "gen_ai.usage.output_tokens": scores.outputUnits,
      "library.cost_micro_eur": scores.costMicroEur,
      "library.items": scores.items,
      "library.revisions": scores.revisions,
      "library.support": scores.support ?? undefined,
      "library.unsupported": scores.unsupported,
      "library.churn": scores.churn ?? undefined,
      "library.contradictions": scores.contradictions,
    });
    return { kind: row.kind };
  }

  /** Whether the budget admits a run of this kind now. */
  private async admits(kind: RunKind): Promise<boolean> {
    return new Ledger(this.hostEnv().DB, this.userId()).admit(
      "agent",
      PRIORITY[kind] ?? "standard",
    );
  }

  /** The run already submitted for this operation, if any: checked before a task changes D1. */
  private submittedFor(operationId: string): RunReceipt | null {
    const existing = this.ctx.storage.sql
      .exec<{ id: string }>("SELECT id FROM librarian_runs WHERE operation_id = ?", operationId)
      .toArray()[0];
    return existing
      ? { runId: existing.id, status: "submitted", reason: "already submitted" }
      : null;
  }

  /** The session a run's conversation is in. */
  private sessionOf(runId: string): string | undefined {
    return this.ctx.storage.sql
      .exec<{ session: string }>("SELECT session FROM librarian_runs WHERE id = ?", runId)
      .toArray()[0]?.session;
  }

  /** Starts a Pi session for a run, once per operation id, and submits its prompt. */
  private async submit(
    kind: RunKind,
    operationId: string,
    prompt: string,
    subject: RunSubject = {},
  ): Promise<RunReceipt> {
    // One at a time per operation id: a second call sees the first one's run (issue #257).
    return this.serially(`submit:${operationId}`, () =>
      this.submitOnce(kind, operationId, prompt, subject),
    );
  }

  private async submitOnce(
    kind: RunKind,
    operationId: string,
    prompt: string,
    subject: RunSubject = {},
  ): Promise<RunReceipt> {
    const already = this.submittedFor(operationId);
    if (already) return already;
    const extensions = this.installExtension();
    // What the owner said about themselves is for runs answering the owner's own words only, never
    // an outside assistant's question or comment, whose answer goes back to that assistant.
    const forOwner =
      OWNER_RUNS.has(kind) &&
      (
        await instructionOf(this.hostEnv().DB, this.userId(), {
          id: "",
          kind: kind as never,
          highlightId: null,
          commentId: subject.commentId ?? null,
          chatMessageId: subject.chatMessageId ?? null,
        })
      )?.author === "owner";
    const { model, effort } = await this.models();
    const thinkingLevel = effort(kind);
    const session = await this.harness.sessions.create({
      agent: {
        model,
        ...(thinkingLevel ? { thinkingLevel } : {}),
        extensions: [
          extensions.metering,
          extensions[ROLE_OF[kind]],
          ...(forOwner ? [extensions.owner] : []),
          // Last, so that what stands before it is the same from day to day and can be cached.
          extensions.today,
        ],
      },
    });
    const runId = newId();
    this.ctx.storage.sql.exec(
      "INSERT INTO librarian_runs (id, operation_id, session, kind, priority, highlight_id, pitch_id, comment_id, chat_message_id, model, items, pending, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      runId,
      operationId,
      session.id,
      kind,
      PRIORITY[kind] ?? "standard",
      subject.highlightId ?? null,
      subject.pitchId ?? null,
      subject.commentId ?? null,
      subject.chatMessageId ?? null,
      model.modelId,
      subject.items ?? 0,
      subject.pending ?? null,
      now(),
    );
    // Before the run reads it, so that no tool call comes first.
    if (subject.shown) noteShown(storedRunNotes(this.ctx.storage.sql), runId, subject.shown);
    try {
      await session.submit(prompt, {
        operationId,
        entry: { kind: `app.${ROLE_OF[kind]}.${kind}`, data: { runId } },
      });
    } catch (error) {
      // Nothing was queued: the row gives up the operation id, so the operation may be tried
      // again instead of being taken as already submitted.
      this.ctx.storage.sql.exec(
        "UPDATE librarian_runs SET operation_id = operation_id || ? || id, scored_at = ? WHERE id = ?",
        GIVEN_UP.failed,
        now(),
        runId,
      );
      throw error;
    }
    // The run is scored when it ends; if this wait is lost, `scoreFinished` scores it when the next run starts.
    this.ctx.waitUntil(
      this.harness
        .session(session.id)
        .wait(operationId)
        .then((result) => {
          // Why a run ended without an answer is kept in the log and the trace (issue #144).
          const { reason } = result;
          if (result.status !== "done")
            console.warn("a Librarian run ended without an answer", {
              runId,
              kind,
              reason,
            });
          return this.finishRun(runId, result.status, reason, result.text);
        })
        .catch((error) => console.error("scoring a run failed", runId, error)),
    );
    return { runId, status: "submitted" };
  }

  /** Runs a task (the `AgentRuntime.run` of this implementation). */
  async run(userId: string, task: AgentTask, operationId?: string): Promise<RunReceipt> {
    this.remember(userId);
    await this.place(userId);
    // Nothing is begun for a library that is being moved (#560): what asked comes again.
    if (this.moving) return { runId: "", status: "skipped", reason: "the library is being moved" };
    // A run whose end was not seen (the object was evicted while waiting) is scored now.
    this.ctx.waitUntil(this.scoreFinished().catch(() => {}));
    const opId = operationId ?? `${task.kind}:${newId()}`;
    // A task runs once at a time per operation id, and compiles one at a time (issue #257): the
    // cron and "Compile now" may ask together, and each would plan the same marks.
    return this.serially(task.kind === "compile" ? "task:compile" : `task:${opId}`, () =>
      this.runTask(task, opId),
    );
  }

  private runTask(task: AgentTask, opId: string): Promise<RunReceipt> {
    switch (task.kind) {
      case "review":
        return review(this.tasks, opId, task.always === true);
      case "periodicals":
        return readPeriodicals(this.tasks, opId);
      case "discover":
        return discover(this.tasks, opId);
      case "references":
        return followReferences(this.tasks, opId, task.highlightId);
      case "chat":
        return answerChat(this.tasks, opId, task.answerId);
      case "pitches":
        return pitches(this.tasks, opId, task.always === true);
      case "grounding":
        return ground(this.tasks, opId, task.pitchId);
      case "compile":
        return compile(this.tasks, opId);
      case "upkeep":
        return upkeep(this.tasks, opId);
      case "comment":
        return answerComment(this.tasks, opId, task.commentId);
    }
  }

  /**
   * Writes the starter draft of a pitch, only because the owner asked (decision 46), and waits
   * for it. A pitch that already has a draft returns that draft.
   */
  async draft(
    userId: string,
    pitchId: string,
  ): Promise<Draft | { refused: string } | { failed: string }> {
    this.remember(userId);
    await this.place(userId);
    if (this.moving) return { refused: MOVING };
    // One draft at a time per pitch: a second request waits and gets the first one's draft
    // instead of paying for another run (issue #257).
    return this.serially(`draft:${pitchId}`, () => draft(this.tasks, userId, pitchId));
  }

  /**
   * An outside assistant asks the Librarian (decision 221). The exchange goes into the owner's
   * Chat under the assistant's name, as a question only. The answer is awaited for a while, and
   * after that asked for with the `questionId` that came back (decision 1816).
   */
  async ask(userId: string, asked: Asked, asker: Asker): Promise<OutsideAnswer> {
    this.remember(userId);
    await this.place(userId);
    if (this.moving) return { refused: MOVING };
    // One question is taken at a time, so the same one sent twice finds the first.
    const started = await this.serially("ask", () => startAsk(this.tasks, asked, asker));
    return "answerId" in started ? answerOf(this.tasks, started.answerId) : started;
  }

  /** An answer as it is written, from now on, or null when no run here is writing it. */
  async follow(answerId: string): Promise<ReadableStream<Uint8Array> | null> {
    return this.answering.live.follow(answerId);
  }

  /**
   * Whether the run that writes this answer is still going. One that ended without this object
   * seeing it is settled now.
   */
  async writes(answerId: string): Promise<boolean> {
    const row = this.ctx.storage.sql
      .exec<{ id: string; session: string }>(
        "SELECT id, session FROM librarian_runs WHERE chat_message_id = ? AND scored_at IS NULL",
        answerId,
      )
      .toArray()[0];
    if (!row) return false;
    await this.placed();
    if (await this.harness.session(row.session).busy()) return true;
    await this.settle(row.id);
    return false;
  }

  /** For tests and diagnostics: the latest 200 runs this object started, and whether each is busy. */
  async runs(): Promise<{ id: string; kind: string; session: string; busy: boolean }[]> {
    const rows = this.ctx.storage.sql
      .exec<{ id: string; kind: string; session: string }>(
        "SELECT id, kind, session FROM librarian_runs ORDER BY created_at DESC LIMIT 200",
      )
      .toArray()
      .reverse();
    return Promise.all(
      rows.map(async (r) => ({ ...r, busy: await this.harness.session(r.session).busy() })),
    );
  }

  /** Waits until a run has settled (tests use it). */
  async settle(runId: string): Promise<{ status: string; reason?: string; text?: string }> {
    await this.placed();
    const row = this.ctx.storage.sql
      .exec<{ operation_id: string; session: string }>(
        "SELECT operation_id, session FROM librarian_runs WHERE id = ?",
        runId,
      )
      .toArray()[0];
    if (!row) return { status: "missing" };
    const result = await this.harness
      .session(row.session)
      .wait(submittedAs(row.operation_id, runId));
    // Scoring is a side record: a failure is logged and leaves the run for scoreFinished.
    await this.finishRun(runId, result.status, result.reason, result.text).catch((e) =>
      console.error("scoring a run failed", runId, e),
    );
    return {
      status: result.status,
      ...(result.reason ? { reason: result.reason } : {}),
      ...(result.text ? { text: result.text } : {}),
    };
  }
}
