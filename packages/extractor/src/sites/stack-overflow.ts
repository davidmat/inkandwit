import type { Block } from "@library/schema";
import { htmlToBlocks } from "../blocks";
import { normaliseCodeBlocks } from "../dom";
import { titleBlock, words } from "./thread";
import type { SiteExtractor } from "./types";

/** The network's sites, which share one page: those with a name of their own and the rest. */
const HOSTS =
  /^(?:(?:(?:ru|es|pt|ja)\.)?stackoverflow\.com|(?:[\w-]+\.)+stackexchange\.com|superuser\.com|serverfault\.com|askubuntu\.com|(?:meta\.)?mathoverflow\.net|stackapps\.com)$/;

/**
 * A question on any site of Stack Exchange: the question, then every answer of the page in its
 * order, each under a heading with its votes (decision 1634).
 */
export const stackOverflow: SiteExtractor = {
  name: "site-stack-overflow",
  version: "2",
  matches: (url) => HOSTS.test(url.hostname) && url.pathname.startsWith("/questions/"),
  extract(document, url) {
    const title = words(document.querySelector("#question-header h1"));
    if (!title) return null;
    normaliseCodeBlocks(document);
    // What the site says of a post ("Locked. There are disputes about this answer's content").
    for (const notice of Array.from(document.querySelectorAll(".js-post-body aside.s-notice")))
      notice.remove();
    const base = { baseUrl: url.toString() };
    const blocks: Block[] = [titleBlock(title)];
    const question = document.querySelector("#question");
    const body = (question ?? document).querySelector(".js-post-body");
    if (body) blocks.push(...htmlToBlocks(body, base));
    const answers = Array.from(document.querySelectorAll(".answer"));
    for (const [i, answer] of answers.entries()) {
      const text = answer.querySelector(".js-post-body");
      if (!text) continue;
      blocks.push(
        { type: "heading", level: 2, content: [{ text: answerLine(answer) }] },
        ...htmlToBlocks(text, { ...base, places: `answer-${i + 1}-` }).map(belowAnswer),
      );
    }
    const all = Number(
      document
        .querySelector("#answers-header [data-answercount]")
        ?.getAttribute("data-answercount"),
    );
    if (all > answers.length)
      blocks.push({
        type: "paragraph",
        content: [
          { text: `The page shows ${answers.length} of ${all} answers.`, marks: ["italic"] },
        ],
      });
    const author = question ? writer(question) : "";
    const published = document
      .querySelector('time[itemprop="dateCreated"]')
      ?.getAttribute("datetime");
    return { blocks, title, ...(author ? { author } : {}), ...(published ? { published } : {}) };
  },
};

/** A heading inside an answer stands below the answer's own. */
function belowAnswer(block: Block): Block {
  return block.type === "heading" && block.level < 3 ? { ...block, level: 3 } : block;
}

function answerLine(answer: Element): string {
  const accepted = / accepted-answer /.test(` ${answer.getAttribute("class") ?? ""} `);
  const name = accepted ? "Accepted answer" : "Answer";
  const votes = Number(answer.getAttribute("data-score") ?? Number.NaN);
  const by = answer.getAttribute("data-author-username")?.trim() || writer(answer);
  return [
    by ? `${name} by ${by}` : name,
    Number.isFinite(votes) &&
      `${votes.toLocaleString("en-US")} ${Math.abs(votes) === 1 ? "vote" : "votes"}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Who wrote a post: the last signature under it, as an edit's stands before the author's. */
function writer(post: Element): string {
  const names = Array.from(
    post.querySelectorAll('.post-signature .user-details a[href*="/users/"]'),
  );
  return words(names.at(-1));
}
