/**
 * The SQL statements written in the API's source, as text: what `queries.test.ts` and
 * `places.test.ts` read. A statement built from parts is judged with the parts that are constants
 * of the same file filled in. It reads text and runs nothing.
 */
// The migrations as text (`schema.gen.ts`) are no source of the app: the migrations have their own checks.
export const SOURCES: Record<string, string> = import.meta.glob(
  ["../src/**/*.ts", "!../src/store/schema.gen.ts"],
  {
    query: "?raw",
    import: "default",
    eager: true,
  },
);

export interface Literal {
  text: string;
  line: number;
}

/** The string and template literals of a source file, comments left out. */
export function literals(source: string): Literal[] {
  const found: Literal[] = [];
  let line = 1;
  let i = 0;
  const template = (): string => {
    // At the character after the opening backtick; returns the text up to the closing one.
    let text = "";
    while (i < source.length && source[i] !== "`") {
      if (source[i] === "\\") {
        text += source.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (source[i] === "$" && source[i + 1] === "{") {
        let depth = 1;
        let inner = "";
        i += 2;
        while (i < source.length && depth > 0) {
          if (source[i] === "`") {
            i++;
            inner += `\`${template()}\``;
            continue;
          }
          if (source[i] === "{") depth++;
          if (source[i] === "}") depth--;
          if (source[i] === "\n") line++;
          if (depth > 0) inner += source[i];
          i++;
        }
        text += `\${${inner}}`;
        continue;
      }
      if (source[i] === "\n") line++;
      text += source[i++];
    }
    i++;
    return text;
  };
  // The last character that was not a space: a `/` after one of these starts a regular expression.
  let last = "";
  while (i < source.length) {
    const c = source[i] as string;
    if (c === "\n") line++;
    if (
      c === "/" &&
      source[i + 1] !== "/" &&
      source[i + 1] !== "*" &&
      "(,=:[!&|?{};\n".includes(last || "\n")
    ) {
      // A regular expression may hold quotes and backticks: skip to its end.
      let inClass = false;
      i++;
      while (i < source.length && (source[i] !== "/" || inClass) && source[i] !== "\n") {
        if (source[i] === "\\") i++;
        else if (source[i] === "[") inClass = true;
        else if (source[i] === "]") inClass = false;
        i++;
      }
      i++;
      last = "/";
      continue;
    }
    if (c.trim()) last = c;
    if (c === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      line += source.slice(i, end).split("\n").length - 1;
      i = end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const start = line;
      let text = "";
      i++;
      while (i < source.length && source[i] !== c && source[i] !== "\n") {
        if (source[i] === "\\") text += source[i++];
        text += source[i++];
      }
      i++;
      found.push({ text, line: start });
      continue;
    }
    if (c === "`") {
      const start = line;
      i++;
      found.push({ text: template(), line: start });
      continue;
    }
    i++;
  }
  return found;
}

/** `const name = <literal>` of a file, to fill into the statements built from them. */
export function constants(source: string): Map<string, string> {
  const named = new Map<string, string>();
  for (const m of source.matchAll(/\bconst (\w+)(?::[^=]+)? =\s*(?:"([^"\n]*)"|`([^`]*)`)/g))
    named.set(m[1] as string, (m[2] ?? m[3]) as string);
  return named;
}

export function filled(text: string, named: Map<string, string>, depth = 0): string {
  if (depth > 3) return text;
  return text.replace(/\$\{(\w+)\}/g, (all, name: string) =>
    named.has(name) ? filled(named.get(name) as string, named, depth + 1) : all,
  );
}

/** A short fingerprint of a whole statement, so two that start alike are told apart. */
export function fingerprint(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export interface Statement {
  /** The file, under `src/`. */
  file: string;
  /** The statement on one line, with the file's constants filled in. */
  sql: string;
  /** What a list knows it by: its file, its first words and the fingerprint of all of it. */
  name: string;
}

/** Every literal of the source that reads, changes or adds rows. */
export function statements(): Statement[] {
  const out = new Map<string, Statement>();
  for (const path of Object.keys(SOURCES).sort()) {
    const source = SOURCES[path] as string;
    const named = constants(source);
    const file = path.replace("../src/", "");
    for (const literal of literals(source)) {
      const sql = filled(literal.text, named).replace(/\s+/g, " ").trim();
      if (!/\b(SELECT|UPDATE|DELETE FROM|INSERT)\b/.test(sql)) continue;
      const name = `${file}: ${sql.slice(0, 90)} #${fingerprint(sql)}`;
      out.set(name, { file, sql, name });
    }
  }
  return [...out.values()];
}

export interface Batch {
  /** The file, under `src/`. */
  file: string;
  /** Everything between the brackets of one `.batch(...)`, as written. */
  text: string;
}

/**
 * Every `.batch(...)` written in the source, with what stands between its brackets. A batch put
 * together from statements made elsewhere is seen only as far as it names them there.
 */
export function batches(): Batch[] {
  const out: Batch[] = [];
  for (const path of Object.keys(SOURCES).sort()) {
    const source = SOURCES[path] as string;
    for (const m of source.matchAll(/\.batch\(/g)) {
      let i = (m.index as number) + m[0].length;
      let depth = 1;
      while (i < source.length && depth > 0) {
        if (source[i] === "(") depth++;
        else if (source[i] === ")") depth--;
        i++;
      }
      out.push({ file: path.replace("../src/", ""), text: source.slice(m.index, i) });
    }
  }
  return out;
}
