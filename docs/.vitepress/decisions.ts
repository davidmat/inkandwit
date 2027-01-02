/**
 * The Decisions page on the docs site (decision 1486). `docs/decisions.md` is one file of some
 * 900 KB, which threads read and add to, and it stays that. Here it is cut at its headings into
 * parts that open fast (`decisions-[part].md` draws each), every row gets its number as an anchor,
 * and "decision 1254" in any page becomes a link to that row. The page `/decisions` lists the
 * parts, and `theme/index.ts` sends `/decisions#d1254` on to the part that holds the row.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("../decisions.md", import.meta.url));

/** The most Markdown a part holds: as HTML it is a fifth larger, and it is to stay under 300 KB. */
const MOST = 212_000;

export interface Part {
  /** From 1, in the order of the file; `/decisions-<number>`. */
  number: number;
  markdown: string;
  headings: string[];
  decisions: number[];
}

const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const numbersIn = (markdown: string) =>
  [...markdown.matchAll(/^\| (\d+) \|/gm)].map((match) => Number(match[1]));

/** Cuts the file at its second-level headings, as many sections to a part as fit. */
export function partsOf(markdown: string, most = MOST): { opening: string; parts: Part[] } {
  const [opening = "", ...sections] = markdown.split(/^(?=## )/m);
  const grouped: string[][] = [];
  let size = 0;
  for (const section of sections) {
    const group = grouped.at(-1);
    if (group && size + bytes(section) <= most) group.push(section);
    else {
      grouped.push([section]);
      size = 0;
    }
    size += bytes(section);
  }
  const parts = grouped.map((group, index) => ({
    number: index + 1,
    markdown: group.join(""),
    headings: group.map((section) => section.slice(3, section.indexOf("\n")).trim()),
    decisions: group.flatMap(numbersIn),
  }));
  return { opening, parts };
}

export const decisionParts = () => partsOf(readFileSync(FILE, "utf8"));

/** VitePress's own way to make an anchor of a heading, so that an old link to one still leads on. */
export const slugify = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036F]/g, "")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: as VitePress has it
    .replace(/[\u0000-\u001f]/g, "")
    .replace(/[\s~`!@#$%^&*()\-_+=[\]{}|\\;:"'“”‘’<>,.?/]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/^(\d)/, "_$1")
    .toLowerCase();

/** Which part holds an anchor of the whole page: a decision's number, or a heading. */
export function anchors(parts: Part[]): Record<string, number> {
  const found: Record<string, number> = {};
  for (const part of parts) {
    for (const heading of part.headings) found[slugify(heading)] ??= part.number;
    for (const decision of part.decisions) found[`d${decision}`] = part.number;
  }
  return found;
}

/** The page `/decisions` as the site has it: what the page is, and where each subject is. */
export function indexPage(opening: string, parts: Part[]): string {
  const lists = parts.map(
    (part) =>
      `## Part ${part.number}\n\n${part.headings
        .map((heading) => `- [${heading}](/decisions-${part.number}#${slugify(heading)})`)
        .join("\n")}\n`,
  );
  return `${opening.trim()}\n\nOn this site the page is in ${parts.length} parts. A decision opens by its number, as in \`/decisions#d1254\`, and Search finds one by its words.\n\n${lists.join("\n")}`;
}

// What markdown-it hands a rule: only what is used here.
interface Token {
  type: string;
  content: string;
  children: Token[] | null;
  attrSet(name: string, value: string): void;
}
interface State {
  tokens: Token[];
  env: { relativePath?: string };
  Token: new (type: string, tag: string, nesting: number) => Token;
}
interface Markdown {
  core: { ruler: { push(name: string, rule: (state: State) => void): void } };
}

const NAMED = /\b[Dd]ecisions? \d+(?:(?:, and |, or |, | and | or | to )\d+)*/g;

/** Gives each row of a decision its anchor, and makes a link of each decision a text names. */
export function decisionLinks(md: Markdown, where: Record<string, number>) {
  md.core.ruler.push("decisions", ({ tokens, env, Token }) => {
    const isDecisions = /^decisions(-\d+)?\.md$/.test(env.relativePath ?? "");
    tokens.forEach((token, index) => {
      if (token.type !== "inline") return;
      const row = tokens[index - 2];
      if (isDecisions && row?.type === "tr_open" && /^\d+$/.test(token.content))
        row.attrSet("id", `d${token.content}`);
      // A heading is no place for a link: it is one itself.
      if (tokens[index - 1]?.type === "heading_open") return;
      let inLink = 0;
      token.children = (token.children ?? []).flatMap((child) => {
        if (child.type === "link_open") inLink++;
        if (child.type === "link_close") inLink--;
        return child.type === "text" && inLink === 0 ? linked(child, where, Token) : [child];
      });
    });
  });
}

function linked(text: Token, where: Record<string, number>, Make: State["Token"]): Token[] {
  const out: Token[] = [];
  const say = (content: string) => {
    if (!content) return;
    const token = new Make("text", "", 0);
    token.content = content;
    out.push(token);
  };
  const link = (content: string, number: string) => {
    const part = where[`d${number}`];
    if (!part) return say(content);
    const open = new Make("link_open", "a", 1);
    open.attrSet("href", `/decisions-${part}#d${number}`);
    out.push(open);
    say(content);
    out.push(new Make("link_close", "a", -1));
  };
  let at = 0;
  for (const match of text.content.matchAll(NAMED)) {
    say(text.content.slice(at, match.index));
    at = match.index + match[0].length;
    // "decision 12" is one link; of "decisions 12 and 13" each number is.
    const numbers = [...match[0].matchAll(/\d+/g)];
    if (numbers.length === 1) link(match[0], numbers[0]?.[0] as string);
    else
      for (const piece of match[0].split(/(\d+)/))
        /^\d+$/.test(piece) ? link(piece, piece) : say(piece);
  }
  say(text.content.slice(at));
  return out.length ? out : [text];
}
