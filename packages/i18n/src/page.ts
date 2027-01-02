/**
 * The words of a page of plain HTML (decision 1920): the site's pages, while it is built, and the
 * extension's connect page, as it opens. The words of an element are one message, with the
 * elements inside it as `<1>…</1>`, as the compiler makes them of JSX; what stands around the words
 * is left as it was. It reads the HTML we write ourselves (every element closed), not any page.
 */
import { parse, type Node as Said } from "./message.ts";

type Element = { tag: string; open: string; close: string; inside: Piece[] };
type Piece = string | Element;

/** Elements that are part of the sentence they stand in. */
const INLINE = new Set("a abbr b cite code em i kbd q small span strong sub sup".split(" "));
const VOID = new Set("br hr img input link meta source".split(" "));
/** Parts of a drawing without an end tag of their own are written `<path />`. */
const TOKENS = /<!--[\s\S]*?-->|<![^>]*>|<\/?[a-zA-Z](?:"[^"]*"|'[^']*'|[^>"'])*>|[^<]+/g;
const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  nbsp: " ",
  rsquo: "’",
  lsquo: "‘",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
  middot: "·",
};

const isElement = (piece: Piece): piece is Element => typeof piece !== "string";
const isWords = (piece: Piece) => !isElement(piece) && !piece.startsWith("<");
const LETTER = /\p{L}/u;

const plain = (text: string) =>
  text
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&(\w+);/g, (whole, name: string) => ENTITIES[name] ?? whole)
    .replace(/[\s\u00a0]+/g, " ");

/** Written back, with the name kept on one line (docs/brand.md). */
const written = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("Ink &amp; Wit", "Ink&nbsp;&amp;&nbsp;Wit");

function read(html: string): Piece[] {
  const root: Piece[] = [];
  const open: Element[] = [];
  for (const [token] of html.matchAll(TOKENS)) {
    const into = open.at(-1)?.inside ?? root;
    const tag = /^<(\/?)([\w-]+)/.exec(token);
    if (!tag) {
      into.push(token);
      continue;
    }
    const name = (tag[2] as string).toLowerCase();
    if (tag[1]) {
      const closed = open.pop();
      if (closed?.tag !== name) throw new Error(`</${name}> closes <${closed?.tag}>`);
      closed.close = token;
      continue;
    }
    const element = { tag: name, open: token, close: "", inside: [] };
    into.push(element);
    if (!VOID.has(name) && !token.endsWith("/>")) open.push(element);
  }
  if (open.length) throw new Error(`<${open.at(-1)?.tag}> is not closed`);
  return root;
}

const html = (piece: Piece): string =>
  isElement(piece) ? piece.open + piece.inside.map(html).join("") + piece.close : piece;

/**
 * An element whose words are not ours to change: a key, an address, a word in another language,
 * and what the page itself says no language changes (`translate="no"`: a name, a fact of a deploy).
 */
const isKept = ({ tag, open }: Element): boolean =>
  tag === "code" ||
  tag === "kbd" ||
  (INLINE.has(tag) && /\s(?:href="mailto:|lang=|translate="no")/.test(open));

const isInline = (piece: Piece): boolean =>
  isElement(piece)
    ? INLINE.has(piece.tag) && (isKept(piece) || piece.inside.every(isInline))
    : isWords(piece);

/** The attributes a person reads or hears. */
const SPOKEN = /\s(alt|aria-label|placeholder|title)="([^"]*)"/g;
const META =
  /^<meta\s[^>]*(?:name|property)="(?:description|og:title|og:description|og:image:alt|twitter:title|twitter:description)"/;

/** Puts what `say` answers for each message of the page in its place. */
export function pageIn(source: string, translate: (text: string) => string): string {
  const say = (text: string) => (text === "Ink & Wit" ? text : translate(text));
  const attributes = (open: string) => {
    const turn = (whole: string, name: string, value: string) =>
      LETTER.test(value)
        ? ` ${name}="${written(say(plain(value))).replaceAll("&nbsp;", " ")}"`
        : whole;
    const spoken = open.replace(SPOKEN, turn);
    return META.test(spoken) ? spoken.replace(/\s(content)="([^"]*)"/, turn) : spoken;
  };
  // The words round the stamp are set to its circle, letter by letter.
  const drop = new Set(["script", "style", "textpath"]);

  function list(pieces: Piece[]): string {
    let out = "";
    let run: Piece[] = [];
    const flush = () => {
      out += sentence(run);
      run = [];
    };
    for (const piece of pieces) {
      if (isInline(piece)) run.push(piece);
      else {
        flush();
        out += isElement(piece) ? whole(piece) : piece;
      }
    }
    flush();
    return out;
  }

  const whole = (element: Element): string =>
    drop.has(element.tag) || isKept(element)
      ? html(element)
      : attributes(element.open) +
        // The name in the tab's title takes no space that does not break.
        (element.tag === "title"
          ? list(element.inside).replaceAll("&nbsp;", " ")
          : list(element.inside)) +
        element.close;

  function sentence(run: Piece[]): string {
    // Links in a row, with no words between them, are each a message of their own.
    if (!run.some((piece) => !isElement(piece) && LETTER.test(plain(piece))))
      return run.map((piece) => (isElement(piece) ? whole(piece) : piece)).join("");
    const elements: Element[] = [];
    const key = (pieces: Piece[]): string =>
      pieces
        .map((piece) => {
          if (!isElement(piece)) return plain(piece);
          const at = elements.push(piece);
          return isKept(piece) ? `<${at}/>` : `<${at}>${key(piece.inside)}</${at}>`;
        })
        .join("");
    const raw = key(run);
    const text = raw.trim();
    const back = (nodes: readonly Said[]): string =>
      nodes
        .map((node) => {
          if (typeof node === "string") return written(node);
          if (!("tag" in node)) return "";
          const element = elements[node.tag - 1];
          if (!element) return "";
          return node.inside
            ? attributes(element.open) + back(node.inside) + element.close
            : html(element);
        })
        .join("");
    return `${/^\s/.test(raw) ? " " : ""}${back(parse(say(text)))}${/\s$/.test(raw) ? " " : ""}`;
  }

  return list(read(source));
}

/** Every message of a page. */
export function pageMessages(source: string): string[] {
  const found: string[] = [];
  pageIn(source, (text) => {
    found.push(text);
    return text;
  });
  return found;
}
