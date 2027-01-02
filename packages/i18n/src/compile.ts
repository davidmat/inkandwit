/**
 * Finds the English an app shows and hands it to the translations, while the app is built
 * (decision 1915). The source stays plain English: `<p>{n} items</p>` is written as it was, and in
 * the build it becomes a call that looks its sentence up in the language of the page. In English
 * the call answers the sentence itself.
 *
 * - The text of an element is one message, with what is computed in it as `{name}` and the elements
 *   inside it as `<1>…</1>`, so a translation can put them in its own order.
 * - A choice between words inside a sentence (`item${n === 1 ? "" : "s"}`) makes a whole message of
 *   each way the sentence can read, never half of one.
 * - A string that is no sentence (a class, a key, a value compared with) is left alone: by where it
 *   stands, by its looks, and by the list `not-text.json` for what those two get wrong.
 */
import ts from "typescript";

export type Message = { text: string; line: number; near: string };

type Part =
  | { kind: "text"; text: string }
  | { kind: "arg"; code: () => string; name: string }
  | { kind: "choice"; on: string; code: () => string; yes: Part[]; no: Part[]; whole: () => string }
  | { kind: "tag"; code: (() => string) | null; inner: Part[]; open: () => string; close: string };

/**
 * Words that mean another thing in another place: for each, where (the end of a file's path, or “a
 * button”) and the name of that use, which follows the word in its key: `Archive@action`.
 */
export type Apart = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** A key without the name of its use. */
export const plainKey = (key: string) => key.replace(/@[a-z]+$/, "");

/** A sentence can read in this many ways at most; past it, its choices are filled in as they are. */
const WAYS = 8;

/** Elements that are part of the sentence they stand in. */
const INLINE = new Set(
  "a abbr b bdi br button cite code em i kbd mark q s span strong sub sup time u var".split(" "),
);

/** Inline, and still no part of the words: a control of its own, or what is typed and not read. */
const OWN = new Set(["button", "code", "kbd"]);

/** Attributes a person reads or hears, whatever their words look like. */
const SPOKEN = new Set(
  "alt aria-description aria-label aria-placeholder aria-roledescription aria-valuetext label placeholder title".split(
    " ",
  ),
);

/** Attributes and properties that are never words for a person. */
const SILENT = new Set(
  "accept as autoComplete charset className class content-type credentials d data-testid dir displayName enterKeyHint form headers href hreflang htmlFor id inputMode key lang method mode name path pattern pathname rel role src style target tag timeZone type url value viewBox xmlns".split(
    " ",
  ),
);

/** What these are called with is for the program. */
const PROGRAM =
  /^(?:console\..*|.*\.(?:querySelector(?:All)?|getElementById|closest|matches|addEventListener|removeEventListener|getItem|setItem|removeItem|startsWith|endsWith|includes|indexOf|split|join|test|match|matchAll|replace|replaceAll|setAttribute|getAttribute|hasAttribute|removeAttribute|setProperty|createElement|createElementNS|getPropertyValue|toggle|add|remove|has|get|set|append|delete|postMessage|dispatchEvent|open|GET|POST|PUT|PATCH|DELETE|go|navigate|format|parse)|matchMedia|createFileRoute\(?.*|lazyRouteComponent|URL|RegExp|Event|CustomEvent|URLSearchParams|Headers|Set|Map|Intl\..*|getComputedStyle|CSS\..*)$/;

const LETTER = /\p{L}/u;

/** Whether a string with no attribute to speak for it looks like words for a person. */
export function readsAsText(text: string): boolean {
  const bare = text.replace(/\{[^}]*\}/g, "X").trim();
  // Words about a mark in brackets, as “Marks such as [source 1] …”.
  if (/^[A-Z][a-z]* [a-z]+ .*\[.*\] [a-z]+ /.test(bare)) return true;
  if (
    !LETTER.test(bare) ||
    /:\/\/|^[./#@?&]|^rgb\(|sans-serif|^(?:[a-z]+\d?, )+[a-z]+\d?$|^\([a-z-]+:|^X[a-z]{2}$|[{}[\]<>=\\|]|^--|\bvar\(|\d(?:px|rem|ms)\b/.test(
      bare,
    )
  )
    return false;
  if (/^[A-Z][a-z’']+(?:[ .,:;?!…]|$)|^\([a-z]+\)$/.test(bare)) return true;
  if (/^X?[a-z-]+(?:[ ][a-z]+-[a-z-]+)+$/.test(bare)) return false; // classes
  return / /.test(bare) && /[a-z]{2}/.test(bare) && !/^[a-z]+(?:-[a-z]+)+ /.test(bare);
}

/** The words of JSX text as React draws them: lines are trimmed and joined, entities are letters. */
function drawn(raw: string): string {
  const lines = raw.split(/\r\n|\n|\r/);
  const kept: string[] = [];
  lines.forEach((line, i) => {
    let words = line.replace(/\t/g, " ");
    if (i > 0) words = words.replace(/^ +/, "");
    if (i < lines.length - 1) words = words.replace(/ +$/, "");
    if (words) kept.push(words);
  });
  const NAMED: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: "\u00a0",
    hellip: "…",
    middot: "·",
    mdash: "—",
    ndash: "–",
    rsquo: "’",
    lsquo: "‘",
    ldquo: "“",
    rdquo: "”",
  };
  return kept.join(" ").replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, name: string) => {
    if (/^#x/i.test(name)) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith("#")) return String.fromCodePoint(Number(name.slice(1)));
    return NAMED[name] ?? whole;
  });
}

export type Compiled = { code: string; messages: Message[] } | null;

/**
 * One source file with its English handed over, or null when it has none. `from` is the module the
 * calls come from; `leave` says which strings are no text after all.
 */
export function compile(
  source: string,
  file: string,
  from = "@library/i18n",
  leave: ReadonlySet<string> = new Set(),
  apart: Apart = {},
): Compiled {
  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const messages: Message[] = [];
  let uses = false;
  let rich = false;

  const line = (node: ts.Node) => tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const before = (node: ts.Node) => source.slice(node.pos, node.getStart());

  /** The source of a node, with every message in it handed over. */
  function emit(node: ts.Node): string {
    const own = special(node);
    if (own !== null) return before(node) + own;
    return rest(node);
  }

  /** The same, for what is inside the node alone. */
  function rest(node: ts.Node): string {
    const children: ts.Node[] = [];
    node.forEachChild((child) => {
      children.push(child);
    });
    children.sort((a, b) => a.pos - b.pos);
    let at = node.pos;
    let out = "";
    for (const child of children) {
      if (child.pos < at) continue;
      out += source.slice(at, child.pos) + emit(child);
      at = child.end;
    }
    return out + source.slice(at, node.end);
  }

  const code = (node: ts.Node) => emit(node).slice(node.getStart() - node.pos);

  function special(node: ts.Node): string | null {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      return source.slice(node.getStart(), node.end);
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return element(node);
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node) || isJoined(node)) {
      const where = place(node);
      if (where === "silent") return ts.isStringLiteralLike(node) ? null : null;
      const parts = words(node);
      if (!parts) return null;
      const said = sentence(parts, node, where === "spoken");
      if (said === null) return null;
      return ts.isJsxAttribute(node.parent) ? `{${said}}` : said;
    }
    return null;
  }

  /** `"a" + b`, where one of the two is written out. */
  function isJoined(node: ts.Node): node is ts.BinaryExpression {
    return (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      (ts.isStringLiteralLike(node.left) ||
        ts.isStringLiteralLike(node.right) ||
        ts.isTemplateExpression(node.left) ||
        ts.isTemplateExpression(node.right) ||
        isJoined(node.left))
    );
  }

  /** What the place a string stands in says of it. */
  function place(node: ts.Node): "spoken" | "silent" | "open" {
    let at: ts.Node = node;
    for (let up = node.parent; up; at = up, up = up.parent) {
      if (
        ts.isParenthesizedExpression(up) ||
        ts.isConditionalExpression(up) ||
        ts.isAsExpression(up) ||
        ts.isSatisfiesExpression(up) ||
        ts.isNonNullExpression(up) ||
        ts.isJsxExpression(up) ||
        ts.isArrayLiteralExpression(up)
      ) {
        if (ts.isConditionalExpression(up) && up.condition === at) return "silent";
        continue;
      }
      if (ts.isBinaryExpression(up)) {
        const op = up.operatorToken.kind;
        if (
          op === ts.SyntaxKind.QuestionQuestionToken ||
          op === ts.SyntaxKind.BarBarToken ||
          op === ts.SyntaxKind.AmpersandAmpersandToken ||
          op === ts.SyntaxKind.PlusToken ||
          op === ts.SyntaxKind.EqualsToken
        ) {
          if (op === ts.SyntaxKind.EqualsToken && up.left.getText().match(/\.(\w+)$/))
            return SILENT.has(up.left.getText().match(/\.(\w+)$/)?.[1] ?? "") ? "silent" : "open";
          continue;
        }
        return "silent";
      }
      // `[a, b].filter(Boolean).join(" · ")` is what it holds.
      if (ts.isPropertyAccessExpression(up) && ts.isArrayLiteralExpression(at)) return "open";
      if (ts.isJsxAttribute(up)) {
        const name = up.name.getText();
        if (SPOKEN.has(name)) return "spoken";
        return SILENT.has(name) || name.startsWith("data-") || /^(on|aria-)/.test(name)
          ? "silent"
          : "open";
      }
      if (ts.isPropertyAssignment(up)) {
        if (up.name === at) return "silent";
        const name = up.name.getText().replace(/["']/g, "");
        // `{ title: … }` is words wherever it stands; `{ name: … }` may be either.
        if (SPOKEN.has(name) && name !== "title") return "spoken";
        return SILENT.has(name) && name !== "name" && !ts.isArrayLiteralExpression(at)
          ? "silent"
          : "open";
      }
      if (ts.isCallExpression(up) || ts.isNewExpression(up)) {
        if (up.expression === at) return "silent";
        return PROGRAM.test(up.expression.getText()) ? "silent" : "open";
      }
      if (
        ts.isElementAccessExpression(up) ||
        ts.isCaseClause(up) ||
        ts.isLiteralTypeNode(up) ||
        ts.isEnumMember(up) ||
        ts.isComputedPropertyName(up) ||
        ts.isExternalModuleReference(up) ||
        ts.isTaggedTemplateExpression(up) ||
        ts.isPropertyAccessExpression(up) ||
        ts.isExpressionStatement(up) ||
        ts.isPropertySignature(up) ||
        ts.isPropertyDeclaration(up)
      )
        return "silent";
      if (
        ts.isVariableDeclaration(up) &&
        /(?:^|_)(?:KEY|CACHE|STORE|URL|EVENT)$/.test(up.name.getText())
      )
        return "silent";
      return "open";
    }
    return "open";
  }

  /** The parts of a string, template or sum of them; null when it is none of these. */
  function words(node: ts.Expression): Part[] | null {
    if (ts.isParenthesizedExpression(node)) return words(node.expression);
    if (ts.isStringLiteralLike(node)) return node.text ? [{ kind: "text", text: node.text }] : [];
    if (ts.isTemplateExpression(node)) {
      const parts: Part[] = [{ kind: "text", text: node.head.text }];
      for (const span of node.templateSpans) {
        parts.push(...filled(span.expression), { kind: "text", text: span.literal.text });
      }
      return parts;
    }
    if (isJoined(node)) return [...side(node.left), ...side(node.right)];
    return null;
  }
  const side = (node: ts.Expression) => words(node) ?? filled(node);

  /** What is computed inside a sentence: a choice between words, or a value with a name. */
  function filled(node: ts.Expression, inElement = false): Part[] {
    if (ts.isParenthesizedExpression(node)) return filled(node.expression, inElement);
    if (ts.isConditionalExpression(node)) {
      const yes = branch(node.whenTrue, inElement);
      const no = branch(node.whenFalse, inElement);
      if (yes && no)
        return [
          {
            kind: "choice",
            on: node.condition.getText(),
            code: () => code(node.condition),
            yes,
            no,
            whole: () => code(node),
          },
        ];
    }
    return [{ kind: "arg", code: () => code(node), name: nameOf(node) }];
  }

  /** One way a choice can go, when it is words: null when it is anything else. */
  function branch(node: ts.Expression, inElement: boolean): Part[] | null {
    if (ts.isParenthesizedExpression(node)) return branch(node.expression, inElement);
    if (inElement && (node.kind === ts.SyntaxKind.NullKeyword || node.getText() === "undefined"))
      return [];
    if (ts.isConditionalExpression(node)) {
      const parts = filled(node, inElement);
      return parts[0]?.kind === "choice" ? parts : null;
    }
    // `n === 1 ? "one" : n` is a choice too; `a ? b : c` alone is a value.
    const other = node.parent as ts.Node;
    if (
      (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) &&
      ts.isConditionalExpression(other) &&
      ts.isStringLiteralLike(other.whenTrue === node ? other.whenFalse : other.whenTrue)
    )
      return [{ kind: "arg", code: () => code(node), name: nameOf(node) }];
    return words(node);
  }

  function nameOf(node: ts.Expression): string {
    if (ts.isIdentifier(node)) return node.text;
    if (ts.isPropertyAccessExpression(node))
      return node.name.text === "length" ? nameOf(node.expression) : node.name.text;
    if (ts.isCallExpression(node)) {
      const called = nameOf(node.expression);
      if (/^(?:toString|trim|toLocaleString|toLowerCase|map|join|at|slice)$/.test(called))
        return ts.isPropertyAccessExpression(node.expression)
          ? nameOf(node.expression.expression)
          : called;
      return called;
    }
    if (ts.isNonNullExpression(node) || ts.isAsExpression(node)) return nameOf(node.expression);
    if (ts.isElementAccessExpression(node)) return nameOf(node.expression).toLowerCase();
    if (ts.isBinaryExpression(node)) return nameOf(node.left);
    if (ts.isJsxElement(node))
      return node.openingElement.tagName.getText().toLowerCase().replace(/\W/g, "");
    if (ts.isJsxSelfClosingElement(node))
      return node.tagName.getText().toLowerCase().replace(/\W/g, "");
    if (ts.isConditionalExpression(node)) return nameOf(node.whenTrue);
    return "value";
  }

  function count(parts: Part[], seen = new Set<string>()): number {
    let ways = 1;
    for (const part of parts) {
      if (part.kind === "tag") ways *= count(part.inner, seen);
      if (part.kind !== "choice" || seen.has(part.on)) continue;
      const inside = new Set([...seen, part.on]);
      ways *= count(part.yes, inside) + count(part.no, inside);
      seen.add(part.on);
    }
    return ways;
  }

  const hasWords = (parts: Part[]): boolean =>
    parts.some((part) =>
      part.kind === "text"
        ? LETTER.test(part.text)
        : part.kind === "tag"
          ? hasWords(part.inner)
          : part.kind === "choice" && (hasWords(part.yes) || hasWords(part.no)),
    );

  /** The choices filled in as they are, for a sentence with too many ways to read. */
  const settled = (parts: Part[]): Part[] =>
    parts.map((part) =>
      part.kind === "choice"
        ? { kind: "arg", code: part.whole, name: "value" }
        : part.kind === "tag"
          ? { ...part, inner: settled(part.inner) }
          : part,
    );

  /** The call, or the choice between calls, that says these parts. */
  function ways(
    parts: Part[],
    known: Map<string, boolean>,
    say: (parts: Part[]) => string,
  ): string {
    const first = firstChoice(parts, known);
    if (!first) return say(resolve(parts, known));
    const yes = ways(parts, new Map(known).set(first.on, true), say);
    const no = ways(parts, new Map(known).set(first.on, false), say);
    return `((${first.code()}) ? ${yes} : ${no})`;
  }

  function firstChoice(
    parts: Part[],
    known: Map<string, boolean>,
  ): (Part & { kind: "choice" }) | null {
    for (const part of parts) {
      if (part.kind === "tag") {
        const inside = firstChoice(part.inner, known);
        if (inside) return inside;
      }
      if (part.kind !== "choice") continue;
      const way = known.get(part.on);
      if (way === undefined) return part;
      const inside = firstChoice(way ? part.yes : part.no, known);
      if (inside) return inside;
    }
    return null;
  }

  const resolve = (parts: Part[], known: Map<string, boolean>): Part[] =>
    parts.flatMap((part) =>
      part.kind === "choice"
        ? resolve(known.get(part.on) ? part.yes : part.no, known)
        : part.kind === "tag"
          ? [{ ...part, inner: resolve(part.inner, known) }]
          : [part],
    );

  /** A message and its values, as the call takes them. */
  function written(parts: Part[]) {
    const values = new Map<string, string>();
    const tags: string[] = [];
    const say = (list: Part[]): string =>
      list
        .map((part) => {
          if (part.kind === "text") return part.text;
          if (part.kind === "arg") {
            let name = part.name.replace(/\W/g, "") || "value";
            const value = part.code();
            for (let i = 2; values.has(name) && values.get(name) !== value; i++)
              name = `${part.name.replace(/\W/g, "") || "value"}${i}`;
            values.set(name, value);
            return `{${name}}`;
          }
          if (part.kind === "choice") return "";
          const at = tags.length + 1;
          tags.push("");
          const inner = part.code === null ? say(part.inner) : "";
          tags[at - 1] =
            part.code === null
              ? `(inside: any) => ${part.open()}{inside}${part.close}`
              : `() => (${part.code()})`;
          return part.code === null ? `<${at}>${inner}</${at}>` : `<${at}/>`;
        })
        .join("");
    const whole = say(parts);
    const text = whole.trim();
    const args = `{${[...values].map(([name, value]) => `${JSON.stringify(name)}: ${value}`).join(", ")}}`;
    return {
      text,
      lead: whole.slice(0, whole.length - whole.trimStart().length),
      tail: text ? whole.slice(whole.trimEnd().length) : "",
      args: values.size ? args : null,
      tags,
    };
  }

  /** A word that means another thing in another place is two messages (`apart.json`). */
  function keyOf(text: string, node: ts.Node): string {
    const places = Object.hasOwn(apart, text) ? apart[text] : undefined;
    if (!places) return text;
    for (const [place, use] of Object.entries(places))
      if (place !== "a button" && file.endsWith(place)) return `${text}@${use}`;
    if (!places["a button"]) return text;
    for (let up: ts.Node | undefined = node; up; up = up.parent) {
      if (ts.isJsxElement(up) || ts.isJsxSelfClosingElement(up))
        return /^(?:button|.*(?:Button|Action|MenuItem))$/.test(tagOf(up) ?? "")
          ? `${text}@action`
          : text;
      // `{ to, label }` and `{ label, href }` are things to do.
      if (
        ts.isObjectLiteralExpression(up) &&
        up.properties.some((property) =>
          /^(?:to|href|run|onClick|onSelect)$/.test(property.name?.getText() ?? ""),
        )
      )
        return `${text}@action`;
    }
    return text;
  }

  const canBeSaid = (parts: Part[]): boolean =>
    parts.every((part) =>
      part.kind === "text"
        ? !/[{}<>]/.test(part.text)
        : part.kind === "choice"
          ? canBeSaid(part.yes) && canBeSaid(part.no)
          : part.kind !== "tag" || canBeSaid(part.inner),
    );

  function note(text: string, node: ts.Node) {
    const near = source.split("\n")[line(node) - 1] ?? "";
    messages.push({ text, line: line(node), near: near.trim().slice(0, 160) });
  }

  function sentence(all: Part[], node: ts.Node, spoken: boolean): string | null {
    if (!hasWords(all) || !canBeSaid(all)) return null;
    const parts = count(all) > WAYS ? settled(all) : all;
    const found: string[] = [];
    let none = false;
    const said = ways(parts, new Map(), (list) => {
      const { text, lead, tail, args } = written(list);
      if (!text) return JSON.stringify(lead);
      const bare = text.replace(/\{\w+\}/g, "");
      if (leave.has(text)) none = true;
      if (LETTER.test(bare)) found.push(keyOf(text, node));
      const call = `$say(${JSON.stringify(keyOf(text, node))}${args ? `, ${args}` : ""})`;
      return lead || tail ? `(${JSON.stringify(lead)} + ${call} + ${JSON.stringify(tail)})` : call;
    });
    if (none || !found.length || (!spoken && !found.some((key) => readsAsText(plainKey(key)))))
      return null;
    for (const text of found) note(text, node);
    uses = true;
    return said;
  }

  /** An element's tags as they are, and its text handed over run by run. */
  function element(node: ts.JsxElement | ts.JsxFragment): string {
    const [open, close] = ts.isJsxElement(node)
      ? [node.openingElement, node.closingElement]
      : [node.openingFragment, node.closingFragment];
    const silent =
      ts.isJsxElement(node) &&
      /^(?:code|pre|kbd|style|script)$/.test(open.getText().slice(1).match(/^\w+/)?.[0] ?? "");
    const inside = silent
      ? node.children.map((child) => emit(child)).join("")
      : runs(node.children);
    return `${code(open)}${inside}${close.getText()}`;
  }

  function runs(children: readonly ts.JsxChild[]): string {
    let out = "";
    let run: ts.JsxChild[] = [];
    const close = () => {
      out += said(run);
      run = [];
    };
    for (const child of children) {
      if (isBlock(child)) {
        close();
        out += emit(child);
      } else run.push(child);
    }
    close();
    return out;
  }

  const tagOf = (node: ts.Node) =>
    ts.isJsxElement(node)
      ? node.openingElement.tagName.getText()
      : ts.isJsxSelfClosingElement(node)
        ? node.tagName.getText()
        : null;

  /** An element that stands on its own ends the sentence before it. */
  function isBlock(node: ts.JsxChild): boolean {
    const tag = tagOf(node);
    return tag !== null && /^[a-z]/.test(tag) && !INLINE.has(tag);
  }

  function partOf(child: ts.JsxChild): Part[] {
    if (ts.isJsxText(child)) {
      const text = drawn(child.text);
      return text ? [{ kind: "text", text }] : [];
    }
    if (ts.isJsxExpression(child))
      return child.expression ? (words(child.expression) ?? filled(child.expression, true)) : [];
    if (
      ts.isJsxElement(child) &&
      /^[a-z]/.test(tagOf(child) ?? "") &&
      !OWN.has(tagOf(child) ?? "")
    ) {
      const inner = child.children.flatMap(partOf);
      if (!child.children.some(isBlock) && hasWords(inner) && canBeSaid(inner))
        return [
          {
            kind: "tag",
            code: null,
            inner,
            open: () => code(child.openingElement),
            close: child.closingElement.getText(),
          },
        ];
    }
    return [{ kind: "tag", code: () => code(child), inner: [], open: () => "", close: "" }];
  }

  /** A run of text and what stands in it, as one message, or as it was when it has no words. */
  function said(run: ts.JsxChild[]): string {
    const plain = () => run.map((child) => emit(child)).join("");
    const speaks = (child: ts.JsxChild) =>
      (ts.isJsxText(child) && LETTER.test(drawn(child.text))) ||
      (ts.isJsxExpression(child) &&
        child.expression !== undefined &&
        words(child.expression) !== null);
    // With words of its own; else each child is looked at by itself.
    if (!run.some(speaks)) return plain();
    // An icon before the words, or a menu after them, is no part of the sentence.
    const isBeside = (child: ts.JsxChild) => {
      if (ts.isJsxText(child)) return !LETTER.test(child.text) && !drawn(child.text).trim();
      if (ts.isJsxExpression(child)) {
        if (!child.expression) return true;
        const parts = filled(child.expression, true);
        return parts[0]?.kind === "arg" && /<[A-Za-z]/.test(child.getText());
      }
      const [part] = partOf(child);
      return (
        part?.kind === "tag" &&
        part.code !== null &&
        !/^(?:code|kbd|strong|em|b|i|cite|q|time|span|mark)$/.test(tagOf(child) ?? "") &&
        !isValue(child)
      );
    };
    let from = 0;
    let to = run.length;
    while (from < to && isBeside(run[from] as ts.JsxChild)) from++;
    while (to > from && isBeside(run[to - 1] as ts.JsxChild)) to--;
    // Nothing but one element: its text is the message, and not the element around it.
    if (to - from === 1 && tagOf(run[from] as ts.JsxChild) !== null) return plain();
    const all = run.slice(from, to).flatMap(partOf);
    if (!hasWords(all) || !canBeSaid(all)) return plain();
    const parts = count(all) > WAYS ? settled(all) : all;
    const found: string[] = [];
    let none = false;
    const node = run.find(speaks) as ts.Node;
    const call = ways(parts, new Map(), (list) => {
      const { text, lead, tail, args, tags } = written(list);
      if (!text) return lead ? JSON.stringify(lead) : "null";
      if (leave.has(text)) none = true;
      if (LETTER.test(text.replace(/\{\w+\}|<\/?\d+\/?>/g, ""))) found.push(keyOf(text, node));
      const key = JSON.stringify(keyOf(text, node));
      if (!tags.length && !args?.includes("<")) {
        const say = `$say(${key}${args ? `, ${args}` : ""})`;
        // A value in a sentence may be an element; `$draw` takes those.
        return args
          ? drawCall(lead, key, args, [], tail)
          : lead || tail
            ? `(${JSON.stringify(lead)} + ${say} + ${JSON.stringify(tail)})`
            : say;
      }
      return drawCall(lead, key, args, tags, tail);
    });
    if (none || !found.length) return plain();
    for (const text of found) note(text, node);
    uses = true;
    const beside = (list: ts.JsxChild[]) => list.map((child) => emit(child)).join("");
    return `${beside(run.slice(0, from))}{${call}}${beside(run.slice(to))}`;
  }

  /** A component that says a value (`<Time at={…} />`) belongs to the sentence, also at its end. */
  const isValue = (child: ts.JsxChild) => /^(?:Time|Ago|Count)$/.test(tagOf(child) ?? "");

  function drawCall(lead: string, key: string, args: string | null, tags: string[], tail: string) {
    rich = true;
    return `$draw(${key}, ${args ?? "{}"}, [${tags.join(", ")}], ${JSON.stringify(lead)}, ${JSON.stringify(tail)})`;
  }

  const out = emit(tree);
  if (!uses && !rich) return null;
  // On the first line, so that a line of the source keeps its number as far as it can.
  return { code: `import { $say, $draw } from ${JSON.stringify(from)}; ${out}`, messages };
}
