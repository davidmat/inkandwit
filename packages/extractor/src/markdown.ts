import type { Block, Inline, Mark, TableRow } from "@library/schema";
import type { Nodes, PhrasingContent, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";

/**
 * Parses Markdown (GFM with `$` math) into canonical blocks. Used for expected corpus output and
 * model repair. Addresses are read against `baseUrl` when it is given.
 */
export function markdownToBlocks(markdown: string, baseUrl?: string): Block[] {
  const tree = fromMarkdown(markdown, {
    extensions: [gfm(), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  });
  resolveReferences(tree);
  if (baseUrl) resolveAddresses(tree, baseUrl);
  return tree.children.flatMap(toBlocks);
}

/** Turns reference-style links (`[text][id]` with an `[id]: url` definition) into plain links. */
function resolveReferences(tree: Nodes): void {
  const urls = new Map<string, string>();
  const collect = (node: Nodes) => {
    if (node.type === "definition") urls.set(node.identifier, node.url);
    if ("children" in node) for (const child of node.children) collect(child);
  };
  collect(tree);
  const rewrite = (node: Nodes) => {
    if (!("children" in node)) return;
    const children: Nodes[] = [];
    for (const child of node.children as Nodes[]) {
      if (child.type !== "linkReference") children.push(child);
      else {
        const url = urls.get(child.identifier);
        // An undefined reference keeps its text without a link.
        if (url === undefined) children.push(...(child.children as Nodes[]));
        else children.push({ type: "link", url, children: child.children });
      }
    }
    (node as { children: Nodes[] }).children = children;
    for (const child of children) rewrite(child);
  };
  rewrite(tree);
}

/** Makes every link's and picture's address absolute. */
function resolveAddresses(node: Nodes, baseUrl: string): void {
  if (node.type === "link" || node.type === "image")
    try {
      node.url = new URL(node.url, baseUrl).href;
    } catch {
      // No address: it stays as it was written, and the reader shows no link for it.
    }
  if ("children" in node) for (const child of node.children) resolveAddresses(child, baseUrl);
}

function toBlocks(node: RootContent): Block[] {
  switch (node.type) {
    case "paragraph": {
      const images = node.children.filter((child) => child.type === "image");
      const content = phrasing(node.children);
      const blocks: Block[] = [];
      if (content.some((part) => ("math" in part ? true : part.text.trim() !== "")))
        blocks.push({ type: "paragraph", content });
      for (const image of images)
        if (image.type === "image")
          blocks.push({ type: "image", src: image.url, alt: image.alt ?? "" });
      return blocks;
    }
    case "heading":
      return [{ type: "heading", level: node.depth, content: phrasing(node.children) }];
    case "code":
      return [
        { type: "code", language: node.lang ? node.lang.toLowerCase() : null, text: node.value },
      ];
    case "math":
      return [{ type: "math", latex: node.value.trim() }];
    case "blockquote":
      return [{ type: "quote", blocks: node.children.flatMap(toBlocks) }];
    case "list": {
      const list: Block = {
        type: "list",
        ordered: node.ordered === true,
        items: node.children.map((item) => item.children.flatMap(toBlocks)),
      };
      if (node.ordered && typeof node.start === "number" && node.start !== 1)
        list.start = node.start;
      return [list];
    }
    case "table": {
      const rows: TableRow[] = node.children.map((row, index) => ({
        cells: row.children.map((cell) => ({
          header: index === 0,
          content: phrasing(cell.children),
        })),
      }));
      return [{ type: "table", rows }];
    }
    case "thematicBreak":
      return [{ type: "rule" }];
    case "html":
      return node.value.trim()
        ? [{ type: "paragraph", content: [{ text: node.value.trim() }] }]
        : [];
    default:
      return [];
  }
}

function phrasing(nodes: PhrasingContent[], marks: Mark[] = [], href?: string): Inline[] {
  const out: Inline[] = [];
  const push = (text: string, m: Mark[]) => {
    const part: Inline = { text };
    if (m.length) part.marks = m;
    if (href) part.href = href;
    out.push(part);
  };
  for (const node of nodes as Nodes[]) {
    switch (node.type) {
      case "text":
        push(node.value.replace(/\n/g, " "), marks);
        break;
      case "inlineCode":
        push(node.value, [...marks, "code"]);
        break;
      case "inlineMath":
        out.push({ math: node.value });
        break;
      case "break":
        push("\n", marks);
        break;
      case "strong":
        out.push(...phrasing(node.children, [...marks, "bold"], href));
        break;
      case "emphasis":
        out.push(...phrasing(node.children, [...marks, "italic"], href));
        break;
      case "delete":
        out.push(...phrasing(node.children, [...marks, "strike"], href));
        break;
      case "link":
        out.push(...phrasing(node.children, marks, node.url));
        break;
      case "html":
        push(node.value, marks);
        break;
      default:
        break;
    }
  }
  return out;
}

/** What Markdown that is kept holds, and Markdown that is compared with the corpus does not. */
export interface MarkdownOptions {
  /** Links with their addresses. */
  links?: boolean;
  /** Pictures, and a link to each video, recording and embed. */
  media?: boolean;
}

/**
 * Renders blocks as Markdown. Without options links keep their text alone and pictures and players
 * their captions, as in the corpus convention.
 */
export function blocksToMarkdown(blocks: Block[], options: MarkdownOptions = {}): string {
  return blocks
    .map((block) => blockToMarkdown(block, options))
    .filter(Boolean)
    .join("\n\n")
    .concat("\n");
}

/** An address as Markdown takes it between the brackets of a link. */
function address(href: string): string {
  return /[\s()<>\\]/.test(href)
    ? `<${href.replace(/\s/g, encodeURIComponent).replace(/[<>\\]/g, encodeURIComponent)}>`
    : href;
}

/** Words as Markdown takes them in a link's square brackets, on one line. */
const label = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\[\]*`_]/g, "\\$&");

function blockToMarkdown(block: Block, options: MarkdownOptions): string {
  const inlineMarkdown = (content: Inline[]) => inlinesMarkdown(content, options);
  const link = (text: string, href: string) =>
    options.media && /^https?:/i.test(href) ? `[${label(text)}](${address(href)})` : "";
  switch (block.type) {
    case "paragraph":
      return plainLines(inlineMarkdown(block.content));
    case "heading":
      return `${"#".repeat(block.level)} ${inlineMarkdown(block.content).replace(/\n/g, " ")}`;
    case "code": {
      const fence = block.text.includes("```") ? "````" : "```";
      return `${fence}${block.language ?? ""}\n${block.text}\n${fence}`;
    }
    case "math":
      return `$$\n${block.latex}\n$$`;
    case "quote":
      return blocksToMarkdown(block.blocks, options)
        .trimEnd()
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n");
    case "list":
      return block.items
        .map((item, index) => {
          const marker = block.ordered ? `${(block.start ?? 1) + index}.` : "-";
          const body = blocksToMarkdown(item, options).trimEnd();
          const indent = " ".repeat(marker.length + 1);
          return `${marker} ${body
            .split("\n")
            .join(`\n${indent}`)
            .replace(/\n\s+\n/g, "\n\n")}`;
        })
        .join(block.items.some((item) => item.length > 1) ? "\n\n" : "\n");
    case "image": {
      // Expected files hold an image's caption as a paragraph (decision 187). What a model says it
      // shows is only in an item that was read (decision 1065), never in an extractor's output.
      const caption = block.caption ? inlineMarkdown(block.caption) : "";
      const shows = block.description
        ? inlineMarkdown([{ text: `Picture: ${block.description}`, marks: ["italic"] }])
        : "";
      const image = link(block.alt, block.src);
      return [image && `!${image}`, caption, shows].filter(Boolean).join("\n\n");
    }
    case "video":
    case "audio": {
      const caption = block.caption ? inlineMarkdown(block.caption) : "";
      const name = block.type === "video" ? "Video" : block.title?.trim() || "Recording";
      return [link(name, block.src), caption].filter(Boolean).join("\n\n");
    }
    case "table": {
      if (!block.rows.length) return "";
      // Markdown has no cell over two columns or rows: the others of its room are empty.
      const grid = tableGrid(block.rows);
      const width = Math.max(...grid.map((row) => row.length));
      const line = (cells: string[]) =>
        `| ${Array.from({ length: width }, (_, i) => cells[i] ?? "").join(" | ")} |`;
      const rows = grid.map((row) =>
        line(
          row.map((content) => inlineMarkdown(content).replace(/\n/g, " ").replace(/\|/g, "\\|")),
        ),
      );
      const [head, ...rest] = rows;
      return [head, `|${"---|".repeat(width)}`, ...rest].join("\n");
    }
    case "embed":
      return link(block.title?.trim() || "Embedded page", block.url);
    case "rule":
      return "---";
  }
}

/** The most columns a table written as Markdown gets, whatever its cells say they stand over. */
const MAX_COLUMNS = 200;

/** A table's cells in the columns they stand in, with an empty one wherever one reaches over. */
export function tableGrid(rows: TableRow[]): Inline[][][] {
  /** For each column, how many more rows a cell above reaches down. */
  const above: number[] = [];
  return rows.map(({ cells }) => {
    const row: Inline[][] = [];
    const skip = () => {
      for (; (above[row.length] ?? 0) > 0; row.push([])) (above[row.length] as number)--;
    };
    for (const cell of cells) {
      skip();
      for (let i = 0; i < (cell.colspan ?? 1) && (i === 0 || row.length < MAX_COLUMNS); i++) {
        above[row.length] = (cell.rowspan ?? 1) - 1;
        row.push(i === 0 ? cell.content : []);
      }
    }
    skip();
    return row;
  });
}

/** Keeps a line of a paragraph that begins as a list, a heading or a quote would a paragraph's. */
function plainLines(markdown: string): string {
  return markdown
    .replace(/^(\s*\d{1,9})([.)])(?=\s|$)/gm, "$1\\$2")
    .replace(/^(\s*)([-+>]|#{1,6})(?=\s|$)/gm, "$1\\$2");
}

function inlinesMarkdown(content: Inline[], options: MarkdownOptions): string {
  const inlineMarkdown = (part: Inline[]) => inlinesMarkdown(part, options);
  const inlineParts = (part: Inline[]) => partsMarkdown(part, options);
  // A run of bold parts (a definition term) is wrapped once, so its italic parts and the spaces
  // between them stay inside the bold.
  const isBold = (part: Inline) =>
    !("math" in part) && part.text !== "\n" && (part.marks ?? []).includes("bold");
  if (content.some(isBold) && !content.every(isBold)) {
    let out = "";
    for (let i = 0; i < content.length; ) {
      let j = i;
      const bold = isBold(content[i] as Inline);
      while (j < content.length && isBold(content[j] as Inline) === bold) j++;
      out += bold ? inlineMarkdown(content.slice(i, j)) : inlineParts(content.slice(i, j));
      i = j;
    }
    return out;
  }
  if (content.length > 1 && content.every(isBold)) {
    const inner = inlineParts(
      content.map((part) =>
        "math" in part ? part : { ...part, marks: (part.marks ?? []).filter((m) => m !== "bold") },
      ),
    );
    const lead = /^\s*/.exec(inner)?.[0] ?? "";
    const trail = /\s*$/.exec(inner)?.[0] ?? "";
    return `${lead}**${inner.trim()}**${trail}`;
  }
  return inlineParts(content);
}

function partsMarkdown(content: Inline[], { links }: MarkdownOptions): string {
  let out = "";
  for (const part of content) {
    if ("math" in part) {
      out += `$${part.math}$`;
      continue;
    }
    if (part.text === "\n") {
      out += "\\\n";
      continue;
    }
    let text = part.text;
    const marks = part.marks ?? [];
    if (marks.includes("code")) {
      const tick = text.includes("`") ? "``" : "`";
      text = `${tick}${text}${tick}`;
    } else {
      // Asterisks, backticks and word-edge underscores in the text are characters, not markup.
      text = text
        .replace(/[\\*`]/g, "\\$&")
        .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\_");
    }
    const lead = /^\s*/.exec(text)?.[0] ?? "";
    const trail = /\s*$/.exec(text)?.[0] ?? "";
    let core = text.trim();
    if (!core) {
      out += text;
      continue;
    }
    if (marks.includes("italic")) core = `*${core}*`;
    if (marks.includes("bold")) core = `**${core}**`;
    if (marks.includes("strike")) core = `~~${core}~~`;
    if (links && part.href) core = `[${core.replace(/[[\]]/g, "\\$&")}](${address(part.href)})`;
    out += lead + core + trail;
  }
  return out.replace(/\*\*\*\*/g, "").replace(/(?<!\*)\*\*(?!\*)/g, "**");
}
