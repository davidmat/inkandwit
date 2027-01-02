/**
 * The Librarian in tests: its model is pi-ai's faux provider, which replays recorded runs, and its
 * object uses the same in-memory vector index and model stand-in as the API under test. Tests run
 * offline, so nothing here reaches AI Gateway (setup installs this for every test file).
 */

import type { TranscriptContext } from "@earendil-works/pi-ai";
import {
  type FauxResponseStep,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { agentHost } from "../src/agent/host";
import { testEnv, vectors } from "./helpers";

export const faux = fauxProvider({
  provider: "recorded",
  models: [{ id: "librarian", reasoning: true }],
});
agentHost.provider = { provider: faux.provider, model: { provider: "recorded", id: "librarian" } };
// The object reads bindings when a run starts, so it always sees the current model stand-in.
agentHost.env = {
  get AI() {
    return testEnv.AI;
  },
  get VECTORS() {
    return vectors as unknown as VectorizeIndex;
  },
  get INGEST() {
    return testEnv.INGEST;
  },
};

/** Has the model answer this many requests with one sentence, for a test of what is around it. */
export const answersPlainly = (times = 20) =>
  faux.setResponses(Array.from({ length: times }, () => fauxAssistantMessage("Nothing yet.")));
// The daily review looks for a feed where a member's saves come from. No test reads the web: one
// that is about this puts its own look here.
agentHost.findSources = async () => [];

/** One recorded model turn: tool calls, or a final answer. */
export type RecordedTurn =
  | { tools: { name: string; arguments: Record<string, unknown> }[] }
  | { text: string };

/**
 * Text the model saw in this request: the system prompt and every message, as one string. Recorded
 * runs use it to pick ids, as the model read them, and tests use it to see what the model was told.
 */
export function seen(context: TranscriptContext): string {
  const parts: string[] = [];
  for (const message of context.messages) {
    const content = (message as { content: unknown }).content;
    if (typeof content === "string") parts.push(content);
    else if (Array.isArray(content))
      for (const part of content as { type: string; text?: string }[])
        if (part.text) parts.push(part.text);
    const sections = (message as { sections?: Record<string, string | null> }).sections;
    if (sections) for (const section of Object.values(sections)) if (section) parts.push(section);
  }
  return parts.join("\n");
}

/**
 * A recorded run as faux steps. In arguments, `@entry(words)` becomes the id of the entry whose
 * line in the prompt contains the words, `@item(words)` likewise for items, highlights, notes and
 * pages, and `@comment` is the comment a comment run answers, so a recording stays
 * valid when ids change between test runs. Every request's text is kept in `requests`.
 */
export function replay(
  turns: RecordedTurn[],
  requests: string[] = [],
  /** How hard each request asked the model to think. */
  levels: (string | undefined)[] = [],
): FauxResponseStep[] {
  return turns.map((turn) => (context: TranscriptContext, options?: { reasoning?: string }) => {
    const text = seen(context);
    requests.push(text);
    levels.push(options?.reasoning);
    // The faux provider estimates usage from the text, as a provider would report it.
    return "tools" in turn
      ? fauxAssistantMessage(
          turn.tools.map((call) => fauxToolCall(call.name, resolve(call.arguments, text) as never)),
          { stopReason: "toolUse" },
        )
      : fauxAssistantMessage(turn.text);
  });
}

function resolve(args: Record<string, unknown>, text: string): Record<string, unknown> {
  const swap = (value: unknown): unknown => {
    // `@comment` is the comment a comment run answers, as its prompt names it.
    if (value === "@comment") {
      const id = text.match(/Comment id: ([A-Za-z0-9-]+)/)?.[1];
      if (!id) throw new Error("the recording names @comment, which the model was not shown");
      return id;
    }
    if (typeof value === "string")
      return value.replace(
        /@(entry|item|highlight|note|page)\(([^)]+)\)/g,
        (mark, kind: string, words: string) => {
          const line = text
            .split("\n")
            .find((l) => l.includes(`[${kind}:`) && l.toLowerCase().includes(words.toLowerCase()));
          const id = line?.match(new RegExp(`\\[${kind}:([A-Za-z0-9-]+)\\]`))?.[1];
          if (!id) throw new Error(`the recording names ${mark}, which the model was not shown`);
          return id;
        },
      );
    if (Array.isArray(value)) return value.map(swap);
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, swap(v)]));
    return value;
  };
  return swap(args) as Record<string, unknown>;
}
