/**
 * The agent runtime behind an internal interface (docs/architecture.md, "Agent roles"; decision
 * 37). The API, the scheduler and the pipeline only use `AgentRuntime`, so Pi Durable on PiHarness
 * (./pi.ts) can be replaced without touching them.
 */
import type { Draft, LibrarianAnswer } from "@library/schema";
import { accountOpen } from "../members";

/** Work handed to a user's Librarian. Events and schedules start it (decision 36). */
export type AgentTask =
  /** The daily queue review, then optional insights. */
  /** `always`: an admin's "Run now", which does not ask whether there is anything to do. */
  | { kind: "review"; always?: boolean }
  /** Read new Periodicals entries and promote picks to Acquisitions. */
  | { kind: "periodicals" }
  /** Search the web on the owner's Topics and suggest what is worth it (decision 186). */
  | { kind: "discover" }
  /** Follow the references cited in a new highlight. */
  | { kind: "references"; highlightId: string }
  /** Answer a Chat message: `answerId` is the Librarian's answer waiting to be written. */
  | { kind: "chat"; answerId: string }
  /** The Publicist looks for pitches, as many as recent reading earns (decision 51). */
  | { kind: "pitches" }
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
   * An outside assistant asks the Librarian a question (decision 221) and waits for the answer.
   * The exchange is shown in the owner's Chat under the assistant's name and is a question only.
   * Throws `AgentBudgetRefused` at 100%.
   */
  ask(userId: string, question: string, asker: { name: string }): Promise<LibrarianAnswer>;
  /**
   * Asks the Publicist for the starter draft of a pitch and waits for it (decision 46). Throws
   * `AgentBudgetRefused` at 100% and `DraftNotWritten` when the run ends without a draft.
   */
  draft(userId: string, pitchId: string): Promise<Draft>;
}

/** The runtime this Worker uses. */
export function agentRuntime(env: Pick<Env, "LIBRARIAN" | "DB">): AgentRuntime {
  return {
    run: async (userId, task, operationId) => {
      // No run starts for a paused account, or for one that is gone, whatever asked for it: a
      // schedule, a queue stage or an event. A run under way finishes.
      if (!(await accountOpen(env.DB, userId)))
        return { runId: "", status: "skipped", reason: "the account is paused" };
      return env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId)).run(userId, task, operationId);
    },
    ask: async (userId, question, asker) => {
      const answer = await env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId)).ask(
        userId,
        question,
        asker,
      );
      if ("refused" in answer) throw new AgentBudgetRefused(answer.refused);
      return answer;
    },
    draft: async (userId, pitchId) => {
      const result = await env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId)).draft(
        userId,
        pitchId,
      );
      if ("refused" in result) throw new AgentBudgetRefused(result.refused);
      if ("failed" in result) throw new DraftNotWritten(result.failed);
      return result;
    },
  };
}

/** Fair use makes this agent work wait now: its message is what the member is told. */
export class AgentBudgetRefused extends Error {}
/** The Publicist's run ended without a draft. */
export class DraftNotWritten extends Error {}
