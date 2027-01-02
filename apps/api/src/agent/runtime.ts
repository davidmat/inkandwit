/**
 * The agent runtime behind an internal interface (docs/architecture.md, "Agent roles"; decision
 * 37). The API, the scheduler and the pipeline only use `AgentRuntime`, so Pi Durable on PiHarness
 * (./pi.ts) can be replaced without touching them.
 */
import type { Draft, LibrarianAnswer } from "@library/schema";
import type { StoreFlag } from "../auth";
import type { Asker } from "../chat";
import { accountOpen } from "../members";
import { registerOf } from "../store/database";
import { STORE_JURISDICTION } from "../store/door";
import type { Asked } from "./tasks/chat";

/** Work handed to a user's Librarian. Events and schedules start it (decision 36). */
export type AgentTask =
  /** The daily queue review, then optional insights. */
  /** `always`: an admin's "Run now", which does not ask whether there is anything to do. */
  | { kind: "review"; always?: boolean }
  /** Read new feed entries and promote picks to Acquisitions. */
  | { kind: "periodicals" }
  /** Search the web on the owner's Topics and suggest what is worth it (decision 186). */
  | { kind: "discover" }
  /** Follow the references cited in a new highlight. */
  | { kind: "references"; highlightId: string }
  /** Answer a Chat message: `answerId` is the Librarian's answer waiting to be written. */
  | { kind: "chat"; answerId: string }
  /** The Publicist looks for pitches, as many as recent reading earns (decision 51). */
  | { kind: "pitches"; always?: boolean }
  /** The Librarian checks a new pitch's claims before it is shown (decision 45). */
  | { kind: "grounding"; pitchId: string }
  /** Take new material into the Encyclopedia, once activity has settled (decision 214). */
  | { kind: "compile" }
  /** Check pages for contradictions, stale claims, orphans and gaps (decision 214). */
  | { kind: "upkeep" }
  /** Answer the owner's comment on a page, or an outside assistant's (decision 216). */
  | { kind: "comment"; commentId: string };

export type AgentTaskKind = AgentTask["kind"];

export interface RunReceipt {
  runId: string;
  /**
   * `submitted`: handed to the model, durably; `done`: finished without the model; `skipped`:
   * nothing to do, or fair use makes it wait (`reason` says which).
   */
  status: "submitted" | "done" | "skipped";
  reason?: string;
}

export interface AgentRuntime {
  /**
   * Hands a task to the user's agent and returns once it is stored. The same `operationId` twice
   * is one run.
   */
  run(userId: string, task: AgentTask, operationId?: string): Promise<RunReceipt>;
  /**
   * An outside assistant asks the Librarian a question (decision 221) and waits for the answer, or
   * asks for the answer to one it asked before. The exchange is shown in the owner's Chat under
   * the assistant's name and is a question only. An answer that takes longer than the wait comes
   * back `pending`, with its `questionId`. Throws `AgentBudgetRefused` when the Librarian rests or
   * has answered enough for the day, and `NotAnswered` when the run failed.
   */
  ask(userId: string, asked: Asked, asker: Asker): Promise<LibrarianAnswer>;
  /** A Chat answer as its run writes it (`answering.ts`), or null when none is writing it. */
  follow(userId: string, answerId: string): Promise<ReadableStream<Uint8Array> | null>;
  /** Whether the run that writes a Chat answer is still going. */
  answering(userId: string, answerId: string): Promise<boolean>;
  /**
   * Asks the Publicist for the starter draft of a pitch and waits for it (decision 46). Throws
   * `AgentBudgetRefused` at 100% and `DraftNotWritten` when the run ends without a draft.
   */
  draft(userId: string, pitchId: string): Promise<Draft>;
}

/**
 * A member's Librarian (decision 1006). Its object keeps its runs and its sessions with the
 * model, which hold words of the library, so it lives where the library does: beside the shared
 * database while the library is there, and in the European Union, as the member's store is, once
 * the library is the member's `own`. The two are different objects of one class: the mover
 * (#560) ends the first when it turns the flag, and the Librarian begins afresh in the second.
 *
 * The local runtime has no jurisdictions, as for the store (`storeOf`).
 */
export function librarianOf(
  env: Pick<Env, "LIBRARIAN" | "ENVIRONMENT">,
  userId: string,
  store: StoreFlag,
) {
  const objects =
    store === "own" && env.ENVIRONMENT !== "local"
      ? env.LIBRARIAN.jurisdiction(STORE_JURISDICTION)
      : env.LIBRARIAN;
  return objects.get(objects.idFromName(userId));
}

/** Where a member's library lives, as the register has it. An unknown member's is `shared`. */
export async function storeFlag(db: D1Database, userId: string): Promise<StoreFlag> {
  const flag = await db
    .prepare("SELECT store FROM users WHERE id = ?")
    .bind(userId)
    .first<StoreFlag>("store");
  return flag ?? "shared";
}

/** The runtime this Worker uses. */
export function agentRuntime(env: Pick<Env, "LIBRARIAN" | "DB" | "ENVIRONMENT">): AgentRuntime {
  // `env.DB` is the member's library where a stage of the queue runs for a moved member: the
  // account's row is the register's.
  const register = registerOf(env.DB);
  const librarian = async (userId: string) =>
    librarianOf(env, userId, await storeFlag(register, userId));
  return {
    run: async (userId, task, operationId) => {
      // No run starts for a paused account, or for one that is gone, whatever asked for it: a
      // schedule, a queue stage or an event. A run under way finishes.
      if (!(await accountOpen(register, userId)))
        return { runId: "", status: "skipped", reason: "the account is paused" };
      return (await librarian(userId)).run(userId, task, operationId);
    },
    ask: async (userId, asked, asker) => {
      const answer = await (await librarian(userId)).ask(userId, asked, asker);
      if ("refused" in answer) throw new AgentBudgetRefused(answer.refused);
      if ("failed" in answer) throw new NotAnswered(answer.failed);
      return answer;
    },
    follow: async (userId, answerId) => (await librarian(userId)).follow(answerId),
    answering: async (userId, answerId) => (await librarian(userId)).writes(answerId),
    draft: async (userId, pitchId) => {
      const result = await (await librarian(userId)).draft(userId, pitchId);
      if ("refused" in result) throw new AgentBudgetRefused(result.refused);
      if ("failed" in result) throw new DraftNotWritten(result.failed);
      return result;
    },
  };
}

/** Fair use makes this agent work wait now: its message is what the member is told. */
export class AgentBudgetRefused extends Error {}
/** An outside assistant's question has no answer: its run failed, or it was never asked. */
export class NotAnswered extends Error {}
/** The Publicist's run ended without a draft. */
export class DraftNotWritten extends Error {}
