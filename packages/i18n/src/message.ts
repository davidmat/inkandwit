/**
 * A message with its values filled in. What a translation may hold is a small part of ICU's
 * message format: `{name}`, `{name, plural, one {…} other {…}}` with `#` for the number,
 * `{name, select, …}`, and `<1>…</1>` or `<1/>` for the elements of the sentence.
 */
export type Node =
  | string
  | { value: string }
  | { tag: number; inside: Node[] | null }
  | { on: string; kind: "plural" | "select"; cases: Record<string, Node[]> };

/** Reads a message; throws on one that is not whole, which the catalogue's test finds. */
export function parse(text: string): Node[] {
  let at = 0;
  const fail = (why: string): never => {
    throw new Error(`${why} at ${at} in "${text}"`);
  };
  function list(until: string | null, plural: string | null): Node[] {
    const nodes: Node[] = [];
    let said = "";
    const flush = () => {
      if (said) nodes.push(said);
      said = "";
    };
    while (at < text.length) {
      const char = text[at] as string;
      if (char === "}") {
        if (until !== "}") fail("a } too many");
        break;
      }
      if (char === "#" && plural) {
        flush();
        nodes.push({ value: plural });
        at++;
        continue;
      }
      if (char === "<") {
        const tag = /^<(\/?)(\d+)(\/?)>/.exec(text.slice(at));
        if (!tag) fail("a < that opens nothing");
        const [whole, closes, number, alone] = tag as unknown as [string, string, string, string];
        if (closes) {
          if (until !== `</${number}>`) fail(`</${number}> closes nothing`);
          break;
        }
        flush();
        at += whole.length;
        if (alone) nodes.push({ tag: Number(number), inside: null });
        else {
          const inside = list(`</${number}>`, plural);
          if (!text.startsWith(`</${number}>`, at)) fail(`<${number}> is not closed`);
          at += number.length + 3;
          nodes.push({ tag: Number(number), inside });
        }
        continue;
      }
      if (char === "{") {
        flush();
        const simple = /^\{(\w+)\}/.exec(text.slice(at));
        if (simple) {
          nodes.push({ value: simple[1] as string });
          at += simple[0].length;
          continue;
        }
        const head = /^\{\s*(\w+)\s*,\s*(plural|select)\s*,/.exec(text.slice(at));
        if (!head) fail("a { that is no value");
        const [whole, on, kind] = head as unknown as [string, string, "plural" | "select"];
        at += whole.length;
        const cases: Record<string, Node[]> = {};
        for (;;) {
          const next = /^\s*(=?[\w-]+)\s*\{/.exec(text.slice(at));
          if (!next) break;
          at += next[0].length;
          cases[next[1] as string] = list("}", kind === "plural" ? on : plural);
          if (text[at] !== "}") fail("a case that is not closed");
          at++;
        }
        const end = /^\s*\}/.exec(text.slice(at));
        if (!end) fail(`${on} is not closed`);
        at += (end as RegExpExecArray)[0].length;
        if (!cases.other) fail(`${on} has no other`);
        nodes.push({ on, kind, cases });
        continue;
      }
      said += char;
      at++;
    }
    flush();
    return nodes;
  }
  const nodes = list(null, null);
  if (at < text.length) fail("text left over");
  return nodes;
}

const rules = new Map<string, Intl.PluralRules>();
function pluralOf(language: string, n: number): string {
  let rule = rules.get(language);
  if (!rule) {
    rule = new Intl.PluralRules(language);
    rules.set(language, rule);
  }
  return rule.select(n);
}

export const numberIn = (value: unknown): number =>
  typeof value === "number" ? value : Number(String(value).replace(/[^\d.-]/g, ""));

/** Walks a message in a language; `put` is given its words, its values and its elements in order. */
export function fill<T>(
  nodes: readonly Node[],
  language: string,
  values: Readonly<Record<string, unknown>>,
  put: { text(text: string): T; value(value: unknown): T; tag(at: number, inside: T[] | null): T },
): T[] {
  return nodes.flatMap((node): T[] => {
    if (typeof node === "string") return [put.text(node)];
    if ("value" in node) return [put.value(values[node.value])];
    if ("tag" in node)
      return [put.tag(node.tag, node.inside && fill(node.inside, language, values, put))];
    const given = values[node.on];
    const way =
      node.kind === "plural"
        ? (node.cases[`=${numberIn(given)}`] ?? node.cases[pluralOf(language, numberIn(given))])
        : node.cases[String(given)];
    return fill(way ?? (node.cases.other as Node[]), language, values, put);
  });
}
