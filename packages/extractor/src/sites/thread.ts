import type { Block } from "@library/schema";

/** One post of a discussion: who wrote it, what, and how far below the first posts it stands. */
export interface ThreadPost {
  /** Nothing when the page names nobody (a deleted account). */
  author: string | undefined;
  /** What else the line of the author says: the file a review's comment is about. */
  about?: string | undefined;
  depth: number;
  blocks: Block[];
}

/** Replies are set below what they answer this many times; a phone has no room for more. */
export const MAX_NESTING = 6;

/**
 * A discussion as blocks (decision 1634): each post begins with its author in bold, and a reply is
 * a quote inside the post it answers. A reply deeper than the nesting goes names whom it answers.
 */
export function threadBlocks(posts: ThreadPost[]): Block[] {
  const top: Block[] = [];
  /** The open posts, each with the list its replies go into. */
  const open: { depth: number; author: string | undefined; into: Block[] }[] = [];
  for (const post of posts) {
    if (!post.blocks.length) continue;
    while (open.length && (open.at(-1)?.depth ?? 0) >= post.depth) open.pop();
    const parent = open.at(-1);
    const deep = open.length > MAX_NESTING;
    const line = byline(post.author, post.about, deep ? parent?.author : undefined);
    const blocks = [...line, ...post.blocks];
    if (!parent) {
      top.push(...blocks);
      open.push({ depth: post.depth, author: post.author, into: top });
    } else if (deep) {
      parent.into.push(...blocks);
      open.push({ depth: post.depth, author: post.author, into: parent.into });
    } else {
      parent.into.push({ type: "quote", blocks });
      open.push({ depth: post.depth, author: post.author, into: blocks });
    }
  }
  return top;
}

function byline(author?: string, about?: string, answering?: string): Block[] {
  if (!author) return [];
  const rest = `${answering ? `, answering ${answering}` : ""}${about ? ` on ${about}` : ""}`;
  return [
    {
      type: "paragraph",
      content: [{ text: author, marks: ["bold"] }, ...(rest ? [{ text: rest }] : [])],
    },
  ];
}

/** A line of facts about the thing itself, set apart by points ("Closed · 12 votes"). */
export function factLine(facts: (string | null | undefined | false)[]): Block[] {
  const text = facts.filter(Boolean).join(" · ");
  return text ? [{ type: "paragraph", content: [{ text }] }] : [];
}

/** An element's words on one line. */
export function words(el: Element | null | undefined): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** The title as the content's first heading. */
export function titleBlock(title: string): Block {
  return { type: "heading", level: 1, content: [{ text: title }] };
}
