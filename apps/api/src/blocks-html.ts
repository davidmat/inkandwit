/**
 * Blocks as the HTML of a page of our own: what a feed sent of an entry, written for the same
 * extractor that reads every other page (`episode-page.ts`).
 */
import type { Block, Inline, Mark } from "@library/schema";

const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ENTITIES[c] ?? c);

const isWeb = (url: string) => /^https?:\/\//i.test(url);

const MARKS: Record<Mark, string> = {
  bold: "strong",
  italic: "em",
  code: "code",
  strike: "s",
  sub: "sub",
  sup: "sup",
};

function inlineHtml(content: Inline[]): string {
  return content
    .map((part) => {
      if ("math" in part) return escapeHtml(`$${part.math}$`);
      let html = escapeHtml(part.text).replace(/\n/g, "<br>");
      for (const mark of part.marks ?? []) {
        html = `<${MARKS[mark]}>${html}</${MARKS[mark]}>`;
      }
      return part.href && isWeb(part.href)
        ? `<a href="${escapeHtml(part.href)}">${html}</a>`
        : html;
    })
    .join("");
}

export function blocksToHtml(blocks: Block[]): string {
  return blocks.map(blockHtml).filter(Boolean).join("\n");
}

function blockHtml(block: Block): string {
  switch (block.type) {
    case "paragraph":
      return `<p>${inlineHtml(block.content)}</p>`;
    case "heading":
      return `<h${block.level}>${inlineHtml(block.content)}</h${block.level}>`;
    case "code": {
      const language = block.language ? ` class="language-${escapeHtml(block.language)}"` : "";
      return `<pre><code${language}>${escapeHtml(block.text)}</code></pre>`;
    }
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      const start = block.ordered && block.start ? ` start="${block.start}"` : "";
      const items = block.items.map((item) => `<li>${blocksToHtml(item)}</li>`).join("");
      return `<${tag}${start}>${items}</${tag}>`;
    }
    case "quote":
      return `<blockquote>${blocksToHtml(block.blocks)}</blockquote>`;
    case "table": {
      const rows = block.rows.map((row) => {
        const cells = row.cells.map((cell) =>
          cell.header
            ? `<th>${inlineHtml(cell.content)}</th>`
            : `<td>${inlineHtml(cell.content)}</td>`,
        );
        return `<tr>${cells.join("")}</tr>`;
      });
      return `<table>${rows.join("")}</table>`;
    }
    case "math":
      return `<p>${escapeHtml(`$$${block.latex}$$`)}</p>`;
    case "image": {
      if (!isWeb(block.src)) return "";
      const image = `<img src="${escapeHtml(block.src)}" alt="${escapeHtml(block.alt)}">`;
      const caption = block.caption?.length ? inlineHtml(block.caption) : "";
      return caption
        ? `<figure>${image}<figcaption>${caption}</figcaption></figure>`
        : `<p>${image}</p>`;
    }
    case "video":
    case "audio":
      return isWeb(block.src)
        ? `<${block.type} controls src="${escapeHtml(block.src)}"></${block.type}>`
        : "";
    case "embed": {
      if (!isWeb(block.url)) return "";
      return `<p><a href="${escapeHtml(block.url)}">${escapeHtml(block.title ?? block.url)}</a></p>`;
    }
    default:
      return "";
  }
}
