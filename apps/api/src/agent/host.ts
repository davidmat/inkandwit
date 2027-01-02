/**
 * What the Librarian's Durable Object uses from its host: the model provider and bindings. Tests
 * replace them (a faux model provider replaying recorded runs, the in-memory vector index), since
 * tests run offline; production uses neither override.
 */

import type { Provider } from "@earendil-works/pi-ai/models";
import type { RUN_KINDS } from "@library/schema/logs";
import type { PiHarness } from "agents/harness/pi";
import type { FindSources } from "../source-suggestion";
import type { LiveAnswers } from "./answering";
import type { RunNotes, Shown } from "./run-notes";
import type { RunReceipt } from "./runtime";

export interface AgentHostOverrides {
  /** A pi-ai provider to use instead of AI Gateway, with the model every session uses. */
  provider?: { provider: Provider; model: { provider: string; id: string } };
  /** Bindings to use instead of the object's own. */
  env?: Partial<Env>;
  /** How long an outside assistant's question waits for its answer, in milliseconds. */
  askWaitMs?: number;
  /** Looks for a site's feeds in place of the web. */
  findSources?: FindSources;
}

export const agentHost: AgentHostOverrides = {};

/** Most tool rounds in one run. */
export const MAX_TURNS = 16;

/** Every kind of run. */
export type RunKind = (typeof RUN_KINDS)[number];

/** What a run is about, beside its prompt. */
export interface RunSubject {
  highlightId?: string;
  pitchId?: string;
  commentId?: string;
  chatMessageId?: string;
  /** Items the run takes in, for the cost per article. */
  items?: number;
  /**
   * What is put back when the run fails (JSON): the material a compile took in, the entries a
   * feeds run marked read, or when the run before it was made.
   */
  pending?: string;
  /** What its prompt lists that it may suggest (decision 1593). */
  shown?: Shown;
}

/** What the stream of a Chat answer and the end of a model turn tell each other, per answer. */
export interface Answering {
  /** The answers as they are written, for whoever follows one. */
  live: LiveAnswers;
  /** How many model turns ended in a tool call, so the stream never shows them. */
  toolTurnsEnded: Map<string, { turns: number }>;
  /** The stream's latest partial write, which a clear waits for. */
  partialWrites: Map<string, Promise<void>>;
}

/** What a kind's task (`./tasks/`) is handed by the object that runs it. */
export interface TaskHost {
  /** The bindings, where `DB` is the member's library wherever it lives. */
  env(): Env;
  userId(): string;
  /** The object's own storage, for what a task keeps between runs. */
  kv: SyncKvStorage;
  waitUntil(work: Promise<unknown>): void;
  harness: PiHarness;
  answering: Answering;
  /** Whether the budget admits a run of this kind now. */
  admits(kind: RunKind): Promise<boolean>;
  /** The run already submitted for this operation, if any: checked before a task changes D1. */
  submittedFor(operationId: string): RunReceipt | null;
  /** Starts a session for a run, once per operation id, and submits its prompt. */
  submit(
    kind: RunKind,
    operationId: string,
    prompt: string,
    subject?: RunSubject,
  ): Promise<RunReceipt>;
  /** The session a run's conversation is in. */
  sessionOf(runId: string): string | undefined;
  /** What the run was shown and counted (`run-notes.ts`), until it has ended. */
  notes: RunNotes;
  /** Waits until a run has ended and what it leaves behind is written. */
  settled(runId: string): Promise<unknown>;
}
