/**
 * The body of an Encyclopedia page as what is drawn of it: headings, lists, paragraphs and figures,
 * with its citations apart from its words. The web app and the iPhone app read a page the same way,
 * and number its sources alike: in the order they are first cited.
 */

/** Words, or a citation: `item:<id>`, `highlight:<id>` or `note:<id>`. */
export type PagePart = string | { cite: string };

export type PageLine =
  | { type: "heading"; text: string }
  | { type: "list"; items: PagePart[][] }
  | { type: "paragraph"; parts: PagePart[] }
  /** A capture shown on its own line (decision 281), which cites its highlight. */
  | { type: "figure"; highlight: string };

const CITE = /\[(item|highlight|note):([A-Za-z0-9-]+)\]/g;
/** A page is drawn without bold, so its marks are no words of it. */
const BOLD = /\*\*(.+?)\*\*/g;
const FIGURE = /^\[figure:([A-Za-z0-9-]+)\]$/;

/** A line's words and citations. Words end where a citation begins, without the space between. */
function parts(line: string): PagePart[] {
  const out: PagePart[] = [];
  let last = 0;
  for (const match of line.matchAll(CITE)) {
    const words = line.slice(last, match.index).replace(/\s+$/, "");
    if (words) out.push(words);
    out.push({ cite: `${match[1]}:${match[2]}` });
    last = match.index + match[0].length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

export function pageLines(body: string): PageLine[] {
  const out: PageLine[] = [];
  for (const block of body.split(/\n{2,}/)) {
    let list: PagePart[][] | null = null;
    for (const raw of block.split("\n")) {
      const line = raw.trim().replace(BOLD, "$1");
      if (!line) continue;
      if (/^[-*] /.test(line)) {
        if (!list) {
          list = [];
          out.push({ type: "list", items: list });
        }
        list.push(parts(line.slice(2)));
        continue;
      }
      list = null;
      const figure = FIGURE.exec(line)?.[1];
      const heading = /^#{1,6} (.*)$/.exec(line)?.[1];
      if (figure) out.push({ type: "figure", highlight: figure });
      else if (heading !== undefined) out.push({ type: "heading", text: heading });
      else out.push({ type: "paragraph", parts: parts(line) });
    }
  }
  return out;
}

/** The words of a body alone, as they are drawn: a comment's passage is found in them. */
export function pageWords(body: string): string {
  const words = (line: PagePart[]) => line.filter((part) => typeof part === "string").join("");
  return pageLines(body)
    .flatMap((line) => {
      if (line.type === "figure") return [];
      if (line.type === "heading") return [line.text];
      return line.type === "list" ? line.items.map(words) : [words(line.parts)];
    })
    .join(" ")
    .replace(/\s+/g, " ");
}

/** The longest passage a comment is on. */
const PASSAGE_MOST = 2000;

/**
 * A passage somebody selected, with the words around it that tell it from the same words elsewhere.
 * `near` is how many characters of the page's words stand before it, where that is known: of the
 * same words twice on a page, the nearest to it is meant.
 */
export function pagePassage(
  body: string,
  selected: string,
  near = 0,
): { quote: string; prefix: string; suffix: string } | null {
  const quote = selected.replace(/\s+/g, " ").trim().slice(0, PASSAGE_MOST).trimEnd();
  if (!quote) return null;
  const words = pageWords(body);
  let at = words.indexOf(quote);
  for (let next = at; next >= 0; next = words.indexOf(quote, next + 1))
    if (Math.abs(next - near) < Math.abs(at - near)) at = next;
  return {
    quote,
    prefix: at > 0 ? words.slice(Math.max(0, at - 40), at) : "",
    suffix: at >= 0 ? words.slice(at + quote.length, at + quote.length + 40) : "",
  };
}
