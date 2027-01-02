import type { OutsideSource } from "@library/schema";
import { Fragment, type ReactNode } from "react";

/**
 * A Chat answer as the models write it: short paragraphs, `-` or `1.` lists, `**bold**`,
 * `*emphasis*`, `` `code` ``, fenced code, simple tables and links, with `#` headings read as bold
 * lines. Built as elements, never as HTML, so nothing in the text can become markup (acceptance
 * round 1: answers showed raw `**`). Words from the web are a stranger's: what is not on this
 * short list stays the characters it is, and a link leads only to an `https:` or `http:` address.
 */
export function ChatText({
  text,
  className,
  places = false,
  sources,
}: {
  text: string;
  className?: string;
  /** The Librarian's own words: where they send the reader to Activity, the word leads there. */
  places?: boolean;
  /** The web pages the text names by number, the first as [1]: each number leads to its page. */
  sources?: OutsideSource[] | undefined;
}) {
  const say = (line: string) => inline(line, places, sources);
  const out: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const bullet = /^\s*[-*•]\s+/;
  const numbered = /^\s*\d{1,6}[.)]\s+/;
  let list: { ordered: boolean; from: number; items: string[] } | null = null;
  let para: string[] = [];
  const flush = () => {
    if (para.length)
      out.push(
        <p key={out.length}>
          {para.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines of fixed text.
            <span key={i}>
              {i ? <br /> : null}
              {say(line)}
            </span>
          ))}
        </p>,
      );
    para = [];
    if (!list) return;
    const items = list.items.map((item, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: items of fixed text.
      <li key={i}>{say(item)}</li>
    ));
    out.push(
      list.ordered ? (
        <ol key={out.length} start={list.from}>
          {items}
        </ol>
      ) : (
        <ul key={out.length}>{items}</ul>
      ),
    );
    list = null;
  };
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] as string;
    const fence = /^\s*(`{3,}|~{3,})[^`]*$/.exec(line)?.[1];
    if (fence) {
      flush();
      const code: string[] = [];
      // One that is not closed, as while an answer is still being written, runs to the end.
      while (++at < lines.length && !closes(lines[at] as string, fence))
        code.push(lines[at] as string);
      out.push(
        // It scrolls sideways by itself, so the keyboard must reach it.
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling box takes the focus.
        <pre key={out.length} tabIndex={0}>
          <code>{code.join("\n")}</code>
        </pre>,
      );
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const head = line.includes("|") ? cells(line) : null;
    if (head && isRule(lines[at + 1], head.length)) {
      flush();
      const rows: string[][] = [];
      at++;
      while (lines[at + 1]?.includes("|")) rows.push(cells(lines[++at] as string));
      out.push(
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling box takes the focus.
        <div key={out.length} className="chat-table" tabIndex={0}>
          <table>
            <thead>
              <tr>
                {head.map((cell, c) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: cells of fixed text.
                  <th key={c} scope="col">
                    {say(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows of fixed text.
                <tr key={r}>
                  {head.map((_, c) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: cells of fixed text.
                    <td key={c}>{say(row[c] ?? "")}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    const ordered = numbered.test(line);
    if (bullet.test(line) || ordered) {
      if (para.length || (list && list.ordered !== ordered)) flush();
      // A list with a blank line between its items goes on counting.
      list ??= { ordered, from: ordered ? Number.parseInt(line, 10) : 1, items: [] };
      list.items.push(line.replace(ordered ? numbered : bullet, ""));
    } else if (/^\s*#{1,6}\s+/.test(line)) {
      flush();
      out.push(
        <p key={out.length}>
          <strong>{say(line.replace(/^\s*#{1,6}\s+/, ""))}</strong>
        </p>,
      );
    } else if (list && /^\s{2,}\S/.test(line)) {
      // A wrapped list item continues on the next line.
      list.items[list.items.length - 1] += ` ${line.trim()}`;
    } else {
      if (list) flush();
      para.push(line);
    }
  }
  flush();
  return <div className={className}>{out}</div>;
}

/** Whether a line ends the fenced code that `fence` opened. */
const closes = (line: string, fence: string) => {
  const mark = line.trim();
  return mark.length >= fence.length && mark === (fence[0] as string).repeat(mark.length);
};

/** The cells of a table's row; a `\|` is a bar inside one. */
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));

/** Whether a line is the rule of dashes under a table's head of so many cells. */
const isRule = (line: string | undefined, columns: number) => {
  if (!line?.includes("-") || !line.includes("|")) return false;
  const rule = cells(line);
  return rule.length === columns && rule.every((cell) => /^:?-+:?$/.test(cell));
};

/**
 * The address a link may lead to, or null: `https:` or `http:`, and no name before an `@`, which
 * makes one site read as another.
 */
export function safeAddress(address: string): string | null {
  if (!/^https?:\/\//i.test(address) || !URL.canParse(address)) return null;
  const url = new URL(address);
  return url.username || url.password ? null : url.href;
}

/** Whether a link's words are themselves an address, of another site than it leads to. */
function disguised(words: string, href: string): boolean {
  const said = words.trim().replace(/^www\./i, "https://www.");
  if (!/^https?:\/\//i.test(said)) return false;
  return !URL.canParse(said) || new URL(said).host !== new URL(href).host;
}

const TOKEN = new RegExp(
  [
    "`[^`]+`",
    // [words](address), the address with one pair of brackets in it at most, and a title.
    String.raw`\[[^\]\n]+\]\([^\s()]+(?:\([^\s()]*\)[^\s()]*)?(?:\s+"[^"]*")?\)`,
    String.raw`\[\d{1,3}\]`,
    String.raw`https?:\/\/[^\s<>"]+`,
    String.raw`\*\*[^*]+\*\*`,
    String.raw`\*[^*\s][^*]*\*`,
    String.raw`(?<!\w)_[^_\s][^_]*_(?!\w)`,
  ].join("|"),
  "gi",
);

const WORDED = /^\[([^\]\n]+)\]\((\S+?)(?:\s+"[^"]*")?\)$/;

/** A sentence's own marks after an address are no part of it, nor a bracket it did not open. */
function bareAddress(token: string): string {
  let address = token;
  for (;;) {
    const last = address.at(-1) ?? "";
    const unopened = last === ")" && address.split("(").length < address.split(")").length;
    if (!unopened && !/[.,;:!?'’”*_\]|]/.test(last)) return address;
    address = address.slice(0, -1);
  }
}

/** `**bold**`, `*em*` or `_em_`, `` `code` ``, links and the numbers of sources inside a line. */
export function inline(text: string, places = false, sources: OutsideSource[] = []): ReactNode[] {
  const out: ReactNode[] = [];
  const words = (from: number, to?: number) => {
    const said = text.slice(from, to);
    if (said) out.push(...(places ? toPlaces(said, from) : [said]));
  };
  const link = (key: string, href: string, label: ReactNode) =>
    out.push(
      <a key={key} href={href} target="_blank" rel="noreferrer noopener">
        {label}
      </a>,
    );
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    let token = match[0];
    const key = `${match.index}`;
    const number = /^\[(\d+)\]$/.exec(token)?.[1];
    if (number) {
      const source = sources[Number(number) - 1];
      const href = source && safeAddress(source.url);
      // A number that names no page stays the characters it is.
      if (!href) continue;
      words(last, match.index);
      out.push(
        <a
          key={key}
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          aria-label={`Web page ${number}: ${source.title ?? source.url}`}
        >
          {token}
        </a>,
      );
      last = match.index + token.length;
      continue;
    }
    const worded = WORDED.exec(token);
    if (/^https?:/i.test(token)) token = bareAddress(token);
    const href = safeAddress(worded ? (worded[2] as string) : token);
    // What may not be a link stays as it was written.
    if (
      (worded || /^https?:/i.test(token)) &&
      (!href || (worded && disguised(worded[1] as string, href)))
    )
      continue;
    words(last, match.index);
    if (href) link(key, href, worded ? (worded[1] as string) : token);
    else if (token.startsWith("**"))
      out.push(<strong key={key}>{inline(token.slice(2, -2), places, sources)}</strong>);
    else if (token.startsWith("`")) out.push(<code key={key}>{token.slice(1, -1)}</code>);
    else out.push(<em key={key}>{inline(token.slice(1, -1), places, sources)}</em>);
    last = match.index + token.length;
  }
  words(last);
  return out;
}

/** "You can undo it from Activity": the place's name, where the words send the reader to it. */
function toPlaces(text: string, at: number): ReactNode[] {
  return text.split(/(?<=\b(?:from|in|under) )(Activity)(?![\w-]| \p{Lu})/u).map((part, i) =>
    i % 2 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: parts of fixed text.
      <a key={`${at}-${i}`} href="/activity">
        {part}
      </a>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: parts of fixed text.
      <Fragment key={`${at}-${i}`}>{part}</Fragment>
    ),
  );
}
