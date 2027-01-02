/**
 * An outside assistant's words are a question, or a comment, only (decisions 172 and 221): a run
 * that answers them may read the library and search, and changes nothing else. The tools that only
 * read are listed here; every other tool refuses in a Chat run answering anyone but the owner. A
 * comment from an outside assistant (a correction, a suggestion, a question) may still be answered
 * the way every comment is: the commented page revised with `write_section`, and the reply with
 * `answer_comment`; nothing else. The prompt says so too, but a prompt is not a rule an assistant's
 * words cannot talk the model out of.
 */
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { instructionOf } from "./cards";
import type { ToolHost } from "./tools";

/** The Librarian's tools that read and never write. */
export const READ_ONLY_TOOLS = new Set([
  "search_library",
  "read_item",
  "search_web",
  "list_reading",
  "list_topics",
  "find_duplicates",
  "link_catalogue",
  "read_page",
  "list_page_kinds",
]);

/**
 * Makes every tool that writes run one at a time (issue #258). Pi runs the calls of one model turn
 * at once unless a tool asks otherwise, and one sequential call makes its whole round sequential:
 * two `write_section` calls on one page would read the same body, and two `propose_acquisition`
 * calls would both read the count under the cap.
 */
export function oneAtATime(tools: ToolRegistration[]): ToolRegistration[] {
  return tools.map((tool) =>
    READ_ONLY_TOOLS.has(tool.name) || tool.executionMode
      ? tool
      : ({ ...tool, executionMode: "sequential" } as ToolRegistration),
  );
}

/**
 * Runs whose prompt carries text from outside the library: feed entries, web search results
 * and the link text of cited references. A prompt injection there must not reach the library, so
 * these runs read and suggest Acquisitions, and every other tool refuses (#246, decision 702).
 */
export const OUTSIDE_TEXT_RUNS = new Set(["periodicals", "discover", "references"]);
const OUTSIDE_TEXT_TOOLS = new Set([...READ_ONLY_TOOLS, "propose_acquisition"]);

/** What a run answering an outside assistant's comment may still do: answer it, on its page. */
function commentAnswer(name: string, args: unknown, pageId: string): boolean {
  if (name === "answer_comment") return true;
  return name === "write_section" && (args as { pageId?: unknown })?.pageId === pageId;
}

const refused = (text: string) => ({
  output: [{ type: "text" as const, text }],
  isError: true,
});

/**
 * Wraps every tool so it refuses a call whose run is not known, and every tool that writes so it
 * also refuses in a run answering an outside assistant (in Chat, all
 * of them; for a comment, all but the answer on the commented page) and in a run that reads text
 * from outside the library (all but `propose_acquisition`).
 */
export function questionOnly(host: ToolHost, tools: ToolRegistration[]): ToolRegistration[] {
  return tools.map((tool) => {
    const execute = tool.execute.bind(tool);
    return {
      ...tool,
      async execute(args, api, ...rest) {
        const run = host.run(String(api.conversationId));
        // A call this object cannot place belongs to nobody's run, so nothing may come of it.
        if (!run) return refused("Not done: this run is not known.");
        if (READ_ONLY_TOOLS.has(tool.name)) return execute(args, api, ...rest);
        if (OUTSIDE_TEXT_RUNS.has(run.kind) && !OUTSIDE_TEXT_TOOLS.has(tool.name))
          return refused(
            "Not done: this run reads text from outside the library, so it may only read and suggest Acquisitions with propose_acquisition.",
          );
        if (run.kind === "chat" || run.kind === "comment") {
          const words = await instructionOf(host.env().DB, host.userId(), run);
          if (run.kind === "chat" && words?.author !== "owner")
            return refused(
              "Not done: an outside assistant's question is a question only; answer it and change nothing.",
            );
          if (
            run.kind === "comment" &&
            words?.author !== "owner" &&
            !(words?.via === "comment" && commentAnswer(tool.name, args, words.pageId))
          )
            return refused(
              "Not done: an outside assistant's comment is answered on its own page only (write_section there, then answer_comment); nothing else changes.",
            );
        }
        return execute(args, api, ...rest);
      },
    } as ToolRegistration;
  });
}
