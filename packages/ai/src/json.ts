/**
 * A forgiving reader for JSON a model wrote (issue #205). Smaller models now and then write an
 * object that is almost JSON: a comma missing between two items or two keys, a comma before a
 * closing bracket, or the same key twice with one value each (`"keyPoints": "a", "keyPoints":
 * "b"` for a list). `JSON.parse` refuses all of these, and the reply is lost.
 *
 * This reader accepts them: a missing comma is taken as read and a trailing one is skipped. A key
 * repeated in one object keeps its last value, as with `JSON.parse`, unless the caller names it in
 * `lists`: then its values are collected into a list. A key named in `lists` may also have its
 * list written without brackets (`"keyPoints": "a", "b", "c"`): the strings that follow it
 * without a key of their own join its list, and a lone string becomes a list of one. Anything else that is not JSON (an unclosed
 * string, a bare word, text cut off part way) is still refused, so a broken reply is not taken
 * for a good one.
 */
export function parseLooseJson(text: string, lists: readonly string[] = []): unknown {
  let at = 0;

  const fail = (what: string): never => {
    throw new SyntaxError(`${what} at position ${at} of the model's JSON`);
  };
  const space = () => {
    while (at < text.length && /\s/.test(text[at] as string)) at++;
  };
  const peek = () => {
    space();
    return text[at];
  };

  function value(): unknown {
    const next = peek();
    if (next === "{") return object();
    if (next === "[") return array();
    if (next === '"') return string();
    const literal = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(at));
    if (!literal) return fail("a value was expected");
    at += literal[0].length;
    return JSON.parse(literal[0]);
  }

  function string(): string {
    const start = at;
    at++;
    while (at < text.length) {
      const char = text[at];
      if (char === "\\") at += 2;
      else if (char === '"') {
        at++;
        return JSON.parse(text.slice(start, at)) as string;
      } else at++;
    }
    return fail("a string was not closed");
  }

  function array(): unknown[] {
    at++;
    const items: unknown[] = [];
    for (;;) {
      const next = peek();
      if (next === "]") {
        at++;
        return items;
      }
      if (next === undefined) return fail("a list was not closed");
      if (next === ",") {
        at++;
        continue;
      }
      items.push(value());
    }
  }

  /**
   * The value of a key named in `lists`: a list, or a string together with the strings after it
   * that have no key of their own (a list whose brackets were left out), as a list.
   */
  function listValue(): unknown {
    const first = value();
    if (typeof first !== "string") return first;
    const items = [first];
    for (;;) {
      const back = at;
      if (peek() === ",") at++;
      if (peek() !== '"') {
        at = back;
        return items;
      }
      const next = string();
      if (peek() === ":") {
        // That string was the next key.
        at = back;
        return items;
      }
      items.push(next);
    }
  }

  function object(): Record<string, unknown> {
    at++;
    const out: Record<string, unknown> = {};
    const repeated = new Set<string>();
    // As `JSON.parse` does: every key is an own property, `__proto__` too.
    const set = (key: string, item: unknown) =>
      Object.defineProperty(out, key, {
        value: item,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    for (;;) {
      const next = peek();
      if (next === "}") {
        at++;
        return out;
      }
      if (next === undefined) return fail("an object was not closed");
      if (next === ",") {
        at++;
        continue;
      }
      if (next !== '"') return fail("a key was expected");
      const key = string();
      if (peek() !== ":") return fail("a colon was expected");
      at++;
      const item = lists.includes(key) ? listValue() : value();
      if (!Object.hasOwn(out, key) || !lists.includes(key)) set(key, item);
      else {
        // A list written as the same key once per item: its values make the list.
        if (!repeated.has(key)) {
          const first = out[key];
          set(key, Array.isArray(first) ? [...first] : [first]);
          repeated.add(key);
        }
        const list = out[key] as unknown[];
        if (Array.isArray(item)) list.push(...item);
        else list.push(item);
      }
    }
  }

  const result = value();
  space();
  if (at < text.length) fail("text follows the JSON");
  return result;
}
