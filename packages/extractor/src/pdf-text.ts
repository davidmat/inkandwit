/**
 * How the words drawn on a PDF's pages become a text (decision 1881). A PDF holds runs of letters
 * at places on a page and says nothing of lines, paragraphs or headings, so they are told from
 * where the runs stand and what type they are set in. Nothing here reads a file: `pdf.ts` does.
 */

/** A run of text on one line, in page coordinates (top-left origin, PDF points). */
export interface Run {
  str: string;
  x: number;
  top: number;
  width: number;
  size: number;
  font: string;
}

export interface Line {
  runs: Run[];
  baseline: number;
  size: number;
  /** Set along the page's side, as a stamp in the margin. */
  turned: boolean;
  /** A heading by the document's own outline, and how deep it stands there, from 0. */
  outlined?: number;
}

export interface Page {
  lines: Line[];
  width: number;
  height: number;
}

export interface Paragraph {
  lines: { line: Line; page: number }[];
  size: number;
  /** A heading's level, or null for a paragraph. */
  level: number | null;
}

/** A line's text, with a space where runs are apart, and where each run starts in it. */
export function lineText(line: Line): { text: string; starts: number[] } {
  let text = "";
  const starts: number[] = [];
  let previous: Run | null = null;
  for (const run of line.runs) {
    if (previous) {
      const gap = run.x - (previous.x + previous.width);
      if (gap > 0.15 * run.size && !/\s$/.test(text) && !/^\s/.test(run.str)) text += " ";
    }
    starts.push(text.length);
    text += run.str;
    previous = run;
  }
  return { text, starts };
}

const words = (line: Line) => lineText(line).text.trim();
const left = (line: Line) =>
  Math.min(...line.runs.map((run) => Math.min(run.x, run.x + run.width)));
const right = (line: Line) =>
  Math.max(...line.runs.map((run) => (run.str.trim() ? Math.max(run.x, run.x + run.width) : 0)));

/** Where a line's words stand apart by more than a space of any text: the runs after such gaps. */
function gapsIn(line: Line): number[] {
  const gaps: number[] = [];
  let end = Number.POSITIVE_INFINITY;
  line.runs.forEach((run, i) => {
    // PDF.js fills a gap with a space as wide as it is.
    if (!run.str.trim()) return;
    if (run.x - end > 1.5 * line.size) gaps.push(i);
    end = run.x + run.width;
  });
  return gaps;
}

/** The size most of a line's letters have: a raised mark or one larger sign does not count. */
export function lineSize(runs: Run[]): number {
  return weightedMedian(runs.map((run) => [run.size, run.str.trim().length]));
}

/** The value half of the weight lies under. */
function weightedMedian(values: [value: number, weight: number][]): number {
  const sorted = values.sort((a, b) => a[0] - b[0]);
  const half = sorted.reduce((sum, [, weight]) => sum + weight, 0) / 2;
  let sum = 0;
  for (const [value, weight] of sorted) {
    sum += weight;
    if (sum >= half) return value;
  }
  return 0;
}

/** The type most of the document's letters are set in. */
export interface Body {
  size: number;
  font: string;
}

export function bodyType(pages: Page[]): Body {
  const sizes: [number, number][] = [];
  const fonts = new Map<string, number>();
  for (const { lines } of pages)
    for (const line of lines) {
      const length = line.runs.reduce((sum, run) => sum + run.str.length, 0);
      sizes.push([line.size, length]);
      for (const run of line.runs) fonts.set(run.font, (fonts.get(run.font) ?? 0) + run.str.length);
    }
  const [font = ""] = [...fonts].sort((a, b) => b[1] - a[1])[0] ?? [];
  return { size: weightedMedian(sizes), font };
}

// ---------------------------------------------------------------------------------------------
// What is on every page

/** How much of a page's height, at its top and at its bottom, a running header or footer is in. */
const EDGE = 0.12;
/** The same for a page's number, which a journal sets further in. */
const NUMBER_EDGE = 0.15;
/**
 * On how many pages a line stands at one place to be a running header: a share of them, since a
 * book has others on its left and its right pages.
 */
const REPEATED = { pages: 2, share: 0.3, always: 8 };
const NUMBER =
  /^[-–—|\s]*(?:page|p\.|seite|pagina|s\.)?\s*(\d{1,5})(?:\s*(?:\/|of|von|van|de)\s*\d{1,5})?[-–—|.\s]*$/i;

/**
 * Takes the running headers, the footers and the page numbers off the pages: lines at the same
 * place at an edge of many pages that say the same but for a number, and numbers that count the
 * pages. They belong to the sheet and not to the text, and would stand in the middle of sentences.
 */
export function withoutFurniture(pages: Page[], body: Body): Page[] {
  if (pages.length < 2) return pages;
  const seen = new Map<string, Set<number>>();
  const at = (line: Line, page: Page, index: number): string[] => {
    const place = line.baseline / page.height;
    if (line.turned || line.size > 1.12 * body.size) return [];
    const within = (edge: number) => place <= edge || place >= 1 - edge;
    if (!within(NUMBER_EDGE)) return [];
    const text = words(line);
    if (!text || text.length > 120) return [];
    const where = Math.round(place * 50);
    const same = text
      .toLowerCase()
      .replace(/^[ivxlc]+$/, "#")
      .replace(/\d+/g, "#")
      .replace(/\s+/g, " ");
    const number = NUMBER.exec(text)?.[1];
    return [
      ...(within(EDGE) ? [`${where} ${same}`] : []),
      ...(number ? [`number ${Number(number) - index}`] : []),
    ];
  };
  pages.forEach((page, index) => {
    for (const line of page.lines)
      for (const key of at(line, page, index)) {
        const on = seen.get(key) ?? new Set();
        seen.set(key, on.add(index));
      }
  });
  const needed = Math.max(REPEATED.pages, Math.min(REPEATED.always, REPEATED.share * pages.length));
  return pages.map((page, index) => ({
    ...page,
    lines: page.lines.filter(
      (line) =>
        !at(line, page, index).some(
          (key) => (seen.get(key)?.size ?? 0) >= (key.startsWith("number ") ? 2 : needed),
        ),
    ),
  }));
}

// ---------------------------------------------------------------------------------------------
// Columns drawn row by row

/** From how many rows on a gap at one place is the space between two columns. */
const COLUMN_ROWS = 3;

/**
 * Puts two columns that were drawn row by row one after the other. Most files draw a column to its
 * end first, and then there is nothing to do; here every row holds a line of each.
 */
export function inColumns(page: Page): Page {
  const cut = (line: Line): [Line, Line] | null => {
    // A row of a table has more than one gap, or figures beside its names.
    if (line.turned || gapsIn(line).length > 1) return null;
    for (const i of gapsIn(line)) {
      const one = { ...line, runs: line.runs.slice(0, i) };
      const two = { ...line, runs: line.runs.slice(i) };
      const wide = (half: Line) =>
        right(half) - left(half) >= 0.12 * page.width && /\p{L}{3}.*\p{L}{3}/u.test(words(half));
      if (wide(one) && wide(two)) return [one, two];
    }
    return null;
  };
  const out: Line[] = [];
  let rows: [Line, Line][] = [];
  const settle = () => {
    const edge = Math.max(...rows.map(([one]) => right(one)));
    const starts = rows.map(([, two]) => left(two)).sort((a, b) => a - b);
    const start = starts[starts.length >> 1] ?? 0;
    const aligned = starts.filter((x) => Math.abs(x - start) < (rows[0]?.[0].size ?? 0)).length;
    if (rows.length >= COLUMN_ROWS && edge < start && aligned >= 0.7 * rows.length)
      out.push(...rows.map(([one]) => one), ...rows.map(([, two]) => two));
    else out.push(...rows.map(([one, two]) => ({ ...one, runs: [...one.runs, ...two.runs] })));
    rows = [];
  };
  for (const line of page.lines) {
    const halves = cut(line);
    if (halves) rows.push(halves);
    else {
      settle();
      out.push(line);
    }
  }
  settle();
  return { ...page, lines: out };
}

// ---------------------------------------------------------------------------------------------
// Lines to paragraphs

/** A line's distance to the one above, as a share of the type's size, in a text set solid. */
const SOLID = 1.2;
/** Past this much of the size a gap parts two paragraphs, in a text set no wider than usual. */
const WIDE = 1.7;

/**
 * The distance between two lines of one paragraph, as a share of the type's size: the one met
 * most after a line that runs to the end of its column. Text with more room between its lines
 * (a report at one and a half or double spacing) has a larger one.
 */
export function usualLeading(pages: Page[], body: Body): number {
  const counts = new Map<number, number>();
  for (const { lines } of pages) {
    const ends = new Map<number, number>();
    const column = (line: Line) => Math.round(left(line) / (2 * body.size || 1));
    for (const line of lines)
      ends.set(column(line), Math.max(ends.get(column(line)) ?? 0, right(line)));
    for (let i = 1; i < lines.length; i++) {
      const above = lines[i - 1] as Line;
      const line = lines[i] as Line;
      const ratio = (line.baseline - above.baseline) / above.size;
      if (Math.abs(line.size - above.size) > 0.1 * above.size || ratio < 0.9 || ratio > 3.5)
        continue;
      const start = left(above);
      if (right(above) - start < 0.8 * ((ends.get(column(above)) ?? 0) - start)) continue;
      if (Math.abs(above.size - body.size) > 0.1 * body.size) continue;
      const key = Math.round(ratio * 20);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const [most] = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] ?? [];
  return most === undefined ? SOLID : most / 20;
}

/** What begins an entry of a list: a bullet, a number, a reference's number in brackets. */
const BULLET = /^[•◦▪‣●○■□◆➢✓–\ue000-\uf8ff]\s*\S/;
const NUMBERED = /^(?:\[(\d{1,3})\]|\(?(\d{1,3})[.)])\s*\D/;
const ENDS = /[.!?:;。！？…]["'”’»)\]]*$/;

/** Cells of a table's row: more than one wide gap in a line. */
function isRow(line: Line): boolean {
  return gapsIn(line).length >= 2;
}

/** Whether a line is set in a type of its own all through, as a heading in bold is. */
function isSetApart(line: Line, body: Body): boolean {
  return line.runs.every((run) => !run.str.trim() || run.font !== body.font);
}

/** A heading in the body's own size: short, in another type, with a sentence of the body under it. */
function isBoldHeading(lines: Line[], index: number, body: Body): boolean {
  const line = lines[index] as Line;
  const next = lines[index + 1];
  const text = words(line);
  return (
    !line.turned &&
    line.size >= 0.95 * body.size &&
    isSetApart(line, body) &&
    text.length <= 100 &&
    /^(?:\d|\p{Lu})/u.test(text) &&
    (text.match(/\p{L}/gu) ?? []).length >= 3 &&
    !/[.,;:-]$/.test(text) &&
    !isRow(line) &&
    next !== undefined &&
    Math.abs(next.size - body.size) <= 0.1 * body.size &&
    !isSetApart(next, body) &&
    words(next).length >= 40
  );
}

/** A page's lines as paragraphs. */
function paragraphsOf(
  page: Page,
  index: number,
  body: Body,
  leading: number,
  /** The number of the last entry of a list: one goes on over what stands between its entries. */
  list: { entry: number | null },
): Paragraph[] {
  const wide = Math.max(WIDE, 1.3 * leading);
  const result: Paragraph[] = [];
  let current: Paragraph | null = null;
  let previous: Line | null = null;
  let heading: "outlined" | "bold" | null = null;
  page.lines.forEach((line, i) => {
    const text = words(line);
    const numbers = NUMBERED.exec(text);
    const number = numbers ? Number(numbers[1] ?? numbers[2]) : null;
    const kind =
      line.outlined !== undefined ? "outlined" : isBoldHeading(page.lines, i, body) ? "bold" : null;
    const starts = (): boolean => {
      if (!current || !previous) return true;
      const gap = line.baseline - previous.baseline;
      if (gap < 0 || gap > wide * previous.size) return true;
      if (Math.abs(line.size - previous.size) > 0.12 * previous.size) return true;
      if (line.turned !== previous.turned) return true;
      // Two lines of one heading stand together.
      if (kind || heading) return kind !== heading || line.outlined !== previous.outlined;
      if (isRow(line) || isRow(previous)) return true;
      const ended = ENDS.test(words(previous));
      if (BULLET.test(text)) return true;
      if (number !== null && (number === 1 || number === (list.entry ?? 0) + 1)) return true;
      const em = line.size;
      const first = (current.lines[0] as { line: Line }).line;
      // An entry set out to the left of its other lines, as in a list of references.
      if (
        current.lines.length > 1 &&
        left(line) < left(previous) - 0.8 * em &&
        Math.abs(left(line) - left(first)) < 0.3 * em
      )
        return true;
      // A paragraph told by its first line alone, which stands in.
      const inward = left(line) - left(previous);
      const next = page.lines[i + 1];
      return (
        ended &&
        inward > 0.8 * em &&
        inward < 4 * em &&
        !NUMBERED.test(words(first)) &&
        !BULLET.test(words(first)) &&
        (!next || next.baseline < line.baseline || left(next) < left(line) - 0.5 * em)
      );
    };
    if (starts()) {
      current = { lines: [], size: line.size, level: null };
      result.push(current);
      if (number !== null) list.entry = number;
    }
    current?.lines.push({ line, page: index });
    previous = line;
    heading = kind;
  });
  return result;
}

const FIRST_LEVEL = 2;
const LAST_LEVEL = 4;

/** Whether a paragraph is a heading by its type's size. */
function isLarge({ lines, size }: Paragraph, body: Body): boolean {
  if (size < 1.15 * body.size || lines.length > 2 || lines.some(({ line }) => line.turned))
    return false;
  const text = lines.map(({ line }) => words(line)).join(" ");
  return text.length < 150 && (text.match(/\p{L}/gu) ?? []).length >= 2;
}

/** The paragraphs of a document, in order, each with the lines it is made of. */
export function paragraphs(pages: Page[], body: Body): Paragraph[] {
  const leading = usualLeading(pages, body);
  const list = { entry: null };
  const all = pages.flatMap((page, index) => paragraphsOf(page, index, body, leading, list));
  const isHeading = (paragraph: Paragraph) => {
    const [first] = paragraph.lines;
    if (!first) return false;
    if (first.line.outlined !== undefined || isLarge(paragraph, body)) return true;
    const { lines } = pages[first.page] as Page;
    return paragraph.lines.length <= 2 && isBoldHeading(lines, lines.indexOf(first.line), body);
  };
  const headings = all.filter(isHeading);
  // The larger its type, the higher a heading stands. Where the document has an outline of its
  // own, that says it.
  const sizes = [...new Set(headings.map(({ size }) => Math.round(size)))].sort((a, b) => b - a);
  for (const heading of headings) {
    const outlined = heading.lines[0]?.line.outlined;
    const deep = outlined ?? sizes.indexOf(Math.round(heading.size));
    heading.level = Math.min(LAST_LEVEL, FIRST_LEVEL + deep);
  }
  // A paragraph cut by the end of its page or of its column goes on after it.
  const result: Paragraph[] = [];
  for (const paragraph of all) {
    const last = result.at(-1);
    if (last && goesOn(last, paragraph)) last.lines.push(...paragraph.lines);
    else result.push(paragraph);
  }
  return result;
}

function goesOn(one: Paragraph, two: Paragraph): boolean {
  if (one.level !== null || two.level !== null) return false;
  if (Math.abs(one.size - two.size) > 0.05 * one.size) return false;
  const end = one.lines.at(-1);
  const start = two.lines[0];
  if (!end || !start || end.line.turned || start.line.turned) return false;
  if (isRow(end.line) || isRow(start.line)) return false;
  // Further down the same column it is a paragraph of its own.
  if (end.page === start.page && start.line.baseline > end.line.baseline) return false;
  const before = words(end.line);
  return !ENDS.test(before) && before.length > 20 && /^\p{Ll}/u.test(words(start.line));
}

// ---------------------------------------------------------------------------------------------
// Words broken at the end of a line

const BROKEN = /(\p{L}[\p{L}\p{N}-]*)-$/u;
const REST = /^(\p{L}[\p{L}\p{N}]*)/u;
/** First parts of words that are written with their hyphen. */
const WITH_HYPHEN =
  /^(?:self|well|non|half|high|low|long|short|cross|multi|state|large|small|open|real|full|all|one|two|three|first|second|third|ex|anti|semi)$/i;

/** Tells which hyphens at the end of a line only break the word there, by the document's own words. */
export class Hyphens {
  private readonly words = new Set<string>();

  constructor(pages: Page[]) {
    let broken = false;
    for (const { lines } of pages)
      for (const line of lines) {
        // The two halves of a broken word are no words.
        const text = words(line).replace(broken ? REST : /^$/, "");
        broken = BROKEN.test(text);
        for (const [word] of text
          .replace(BROKEN, "")
          .matchAll(/\p{L}[\p{L}\p{N}]*(?:-\p{L}[\p{L}\p{N}]*)*/gu))
          this.words.add(word.toLowerCase());
      }
  }

  /** Whether the hyphen `before` ends with goes when `after` follows it. */
  goes(before: string, after: string): boolean {
    if (before.endsWith("\u00ad")) return true;
    const first = BROKEN.exec(before)?.[1]?.toLowerCase();
    const rest = REST.exec(after)?.[1]?.toLowerCase();
    if (!first || !rest) return false;
    if (this.words.has(`${first}${rest}`)) return true;
    if (this.words.has(`${first}-${rest}`) || /^\p{Lu}/u.test(after)) return false;
    // `state-of-the-` has its hyphens, and so have two words that stand alone elsewhere.
    if (first.includes("-") || WITH_HYPHEN.test(first)) return false;
    return !(first.length > 2 && this.words.has(first) && this.words.has(rest));
  }
}

// ---------------------------------------------------------------------------------------------
// The title

/** What a writing program puts where the title goes: its file's name, or a stand-in. */
const NO_TITLE =
  /\.(?:docx?|rtf|odt|tex|dvi|ps|eps|pdf|pptx?|key|xlsx?|indd|qxd|pages|html?|txt|md)$|^microsoft (?:word|powerpoint|excel)\b|^(?:untitled|unbenannt|sans titre|sin título|naamloos|document|dokument|slide|presentation|powerpoint presentation|powerpoint-präsentation|no title|title|new document|print|scan)[\s_-]*\d*$/i;
/** One word as a file is named: `draft_v3`, `1706.03762`, `main`. */
const LIKE_A_FILE = /^(?=\S*[_\d]|[^\p{Lu}]*$)\S+$/u;
const NO_AUTHOR =
  /^(?:user|admin|administrator|owner|author|unknown|anonymous|root|guest|default|microsoft|microsoft office user|windows user|pc|home|test)$|[\\@]/i;

/**
 * The document's title: the one it was given, unless that is its file's name or its program's
 * words, and else its largest type on the first page.
 */
export function titleOf(given: unknown, first: Page | undefined, body: Body): string | null {
  const title = typeof given === "string" ? given.replace(/\s+/g, " ").trim() : "";
  const usable = title && !NO_TITLE.test(title) && /[\p{L}\p{N}]/u.test(title);
  if (usable && !LIKE_A_FILE.test(title)) return title;
  return largestType(first, body) ?? (usable ? title : null);
}

function largestType(page: Page | undefined, body: Body): string | null {
  if (!page) return null;
  const lines = page.lines.filter(
    (line) =>
      !line.turned &&
      line.baseline <= 0.6 * page.height &&
      (words(line).match(/\p{L}/gu) ?? []).length >= 2,
  );
  // A journal's name over its article, which the page names again with its number and year.
  const isBanner = (line: Line) => {
    const name = words(line);
    return page.lines.some((other) => {
      const text = words(other);
      return (
        text.length > name.length && text.startsWith(name) && /^\W*\d/.test(text.slice(name.length))
      );
    });
  };
  const size = Math.max(0, ...lines.filter((line) => !isBanner(line)).map((line) => line.size));
  if (!size || size < 1.1 * body.size) return null;
  const start = lines.findIndex(
    (line) => Math.abs(line.size - size) <= 0.03 * size && !isBanner(line),
  );
  const title: string[] = [];
  for (let i = start; i < lines.length && title.length < 4; i++) {
    const line = lines[i] as Line;
    const above = lines[i - 1];
    if (line.size < 0.97 * size) break;
    if (title.length && above && line.baseline - above.baseline > 2 * size) break;
    title.push(words(line));
  }
  const text = title.join(" ").replace(/\s+/g, " ").trim();
  return text.length <= 300 ? text : null;
}

/** Who wrote it, unless what is there is the name somebody signs in to their computer with. */
export function authorOf(given: unknown): string | null {
  const author = typeof given === "string" ? given.replace(/\s+/g, " ").trim() : "";
  if (!author || NO_AUTHOR.test(author) || /^[a-z0-9._-]+$/.test(author)) return null;
  return author;
}
