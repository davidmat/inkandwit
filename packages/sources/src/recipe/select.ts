/**
 * CSS selectors over a page, in time that grows with the page and the selector and with nothing
 * else (#1166, decision 1626). Each step is one pass over all elements: it marks the
 * ones that fit, from the marks of the step before.
 */
import { AttributeAction, parse, type Selector, SelectorType } from "css-what";
import type { Page, PageElement } from "./page";

/** Steps and conditions in one selector: each is a pass over the page. */
export const MAX_CONDITIONS = 40;

type Marks = Uint8Array;
type Test = (element: PageElement) => boolean;
interface Step {
  /** How it is reached from the step before; null for a first one. */
  from: SelectorType | null;
  conditions: Selector[];
}

export type Compiled = Step[][];

/** Reads a selector; throws when it is none, or uses what this engine does not know. */
export function compile(selector: string): Compiled {
  let conditions = 0;
  const check = (groups: Selector[][]): void => {
    for (const group of groups)
      for (const part of group) {
        if (++conditions > MAX_CONDITIONS) throw new Error("the selector is too long");
        if (part.type === SelectorType.Pseudo) {
          if (Array.isArray(part.data) && GROUPS.has(part.name)) check(part.data);
          else if (part.name === "scope") continue;
          else pseudo(part.name, part.data);
        } else if (!KNOWN.has(part.type)) throw new Error(`${part.type} is not known`);
      }
  };
  const groups = parse(selector);
  check(groups);
  const compiled = groups.map(steps);
  if (!compiled.length) throw new Error("the selector is empty");
  return compiled;
}

const GROUPS = new Set(["not", "is", "where", "matches", "any", "has"]);
const KNOWN = new Set<SelectorType>([
  SelectorType.Tag,
  SelectorType.Universal,
  SelectorType.Attribute,
  SelectorType.Child,
  SelectorType.Descendant,
  SelectorType.Adjacent,
  SelectorType.Sibling,
]);
const COMBINATORS = new Set<SelectorType>([
  SelectorType.Child,
  SelectorType.Descendant,
  SelectorType.Adjacent,
  SelectorType.Sibling,
]);

function steps(group: Selector[]): Step[] {
  const found: Step[] = [{ from: null, conditions: [] }];
  group.forEach((part, i) => {
    if (!COMBINATORS.has(part.type)) (found[found.length - 1] as Step).conditions.push(part);
    else if (i === 0) (found[0] as Step).from = part.type;
    else found.push({ from: part.type, conditions: [] });
  });
  if (!found[found.length - 1]?.conditions.length) throw new Error("the selector ends in a step");
  return found;
}

/**
 * The elements a selector finds, in the page's order. `scope` marks what `:scope` stands for, and
 * what a selector that begins with a step (`> a`) begins at.
 */
export function find(page: Page, compiled: Compiled, scope?: Iterable<PageElement>): PageElement[] {
  let marks: Marks | null = null;
  if (scope) {
    marks = new Uint8Array(page.elements.length);
    for (const element of scope) marks[element.at] = 1;
  }
  const found = union(page, compiled, marks);
  return page.elements.filter((element) => found[element.at]);
}

/** The elements that fit any of the alternatives. */
function union(page: Page, compiled: Compiled, scope: Marks | null): Marks {
  const all = new Uint8Array(page.elements.length);
  for (const chain of compiled) {
    const some = forward(page, chain, scope);
    for (let i = 0; i < all.length; i++) if (some[i]) all[i] = 1;
  }
  return all;
}

/** A chain from its first step to its last: what fits a step is reached from what fit the one before. */
function forward(page: Page, chain: Step[], scope: Marks | null): Marks {
  let before = scope;
  for (const step of chain) {
    const fits = condition(page, step.conditions, scope);
    const marks = new Uint8Array(page.elements.length);
    // For an element: whether one around it, or one before it under the same parent, was marked.
    const near = new Uint8Array(page.elements.length);
    for (const element of page.elements) {
      const { at } = element;
      let reached = step.from === null;
      if (step.from === SelectorType.Child || step.from === SelectorType.Descendant) {
        const up = element.parent?.at;
        if (up !== undefined && before) {
          near[at] = before[up] || (near[up] ?? 0);
          reached = Boolean(step.from === SelectorType.Child ? before[up] : near[at]);
        }
      } else if (step.from !== null) {
        const prior = element.previous?.at;
        if (prior !== undefined && before) {
          near[at] = before[prior] || (near[prior] ?? 0);
          reached = Boolean(step.from === SelectorType.Adjacent ? before[prior] : near[at]);
        }
      }
      if (reached && fits(element)) marks[at] = 1;
    }
    before = marks;
  }
  return before ?? new Uint8Array(page.elements.length);
}

/** `:has()`: from a chain's last step back to the elements it can be reached from. */
function backward(page: Page, chain: Step[], scope: Marks | null): Marks {
  const { elements } = page;
  let marks: Marks | null = null;
  for (let s = chain.length - 1; s >= 0; s--) {
    const step = chain[s] as Step;
    const fits = condition(page, step.conditions, scope);
    const here = new Uint8Array(elements.length);
    for (const element of elements)
      if ((!marks || marks[element.at]) && fits(element)) here[element.at] = 1;
    const from = step.from ?? SelectorType.Descendant;
    const reached = new Uint8Array(elements.length);
    const around = from === SelectorType.Child || from === SelectorType.Descendant;
    const far = from === SelectorType.Descendant || from === SelectorType.Sibling;
    for (let i = elements.length - 1; i >= 0; i--) {
      const target = around ? elements[i]?.parent : elements[i]?.previous;
      if (target && (here[i] || (far && reached[i]))) reached[target.at] = 1;
    }
    marks = reached;
  }
  return marks ?? new Uint8Array(elements.length);
}

/** One test for all the conditions of a step. What looks at other elements is worked out first. */
function condition(page: Page, conditions: Selector[], scope: Marks | null): Test {
  const tests = conditions.map((part): Test => {
    switch (part.type) {
      case SelectorType.Tag: {
        const name = part.name.toLowerCase();
        return (element) => element.tag === name;
      }
      case SelectorType.Universal:
        return () => true;
      case SelectorType.Attribute:
        return attribute(part.name, part.action, part.value, part.ignoreCase === true);
      case SelectorType.Pseudo: {
        if (Array.isArray(part.data) && GROUPS.has(part.name)) {
          const chains = part.data.map(steps);
          if (part.name !== "has") {
            const marks = union(page, chains, scope);
            return part.name === "not"
              ? (element) => !marks[element.at]
              : (element) => Boolean(marks[element.at]);
          }
          const all = chains.map((chain) => backward(page, chain, scope));
          return (element) => all.some((marks) => marks[element.at]);
        }
        if (part.name === "scope")
          return scope ? (element) => Boolean(scope[element.at]) : (element) => !element.parent;
        return pseudo(part.name, part.data);
      }
      default:
        throw new Error(`${part.type} is not known`);
    }
  });
  return (element) => tests.every((test) => test(element));
}

function attribute(name: string, action: AttributeAction, value: string, anyCase: boolean): Test {
  const written = (text: string) => (anyCase ? text.toLowerCase() : text);
  const wanted = written(value);
  const key = name.toLowerCase();
  const fits = (test: (given: string) => boolean): Test => {
    return (element) => {
      const given = element.attributes[key];
      return given !== undefined && test(written(given));
    };
  };
  switch (action) {
    case AttributeAction.Exists:
      return fits(() => true);
    case AttributeAction.Equals:
      return fits((given) => given === wanted);
    case AttributeAction.Element:
      if (!wanted || /\s/.test(wanted)) return () => false;
      return fits((given) => given.includes(wanted) && given.split(/\s+/).includes(wanted));
    case AttributeAction.Any:
      return fits((given) => wanted !== "" && given.includes(wanted));
    case AttributeAction.Start:
      return fits((given) => wanted !== "" && given.startsWith(wanted));
    case AttributeAction.End:
      return fits((given) => wanted !== "" && given.endsWith(wanted));
    case AttributeAction.Hyphen:
      return fits((given) => given === wanted || given.startsWith(`${wanted}-`));
    case AttributeAction.Not:
      return (element) => written(element.attributes[key] ?? "") !== wanted;
  }
}

/** A pseudo-class that asks about the element and its place alone. */
function pseudo(name: string, data: unknown): Test {
  const ofParent = (element: PageElement, count: (parent: PageElement) => number) =>
    element.parent ? count(element.parent) : null;
  const fromEnd = (element: PageElement) =>
    (ofParent(element, (parent) => parent.children) ?? 1) - element.nth + 1;
  const typeFromEnd = (element: PageElement) =>
    (ofParent(element, (parent) => parent.kinds.get(element.tag) ?? 1) ?? 1) -
    element.nthOfType +
    1;
  const counted = (place: (element: PageElement) => number): Test => {
    const wanted = nth(data);
    return (element) => wanted(place(element));
  };
  if (!name.startsWith("nth-") && data !== null) throw new Error(`:${name}() is not known`);
  switch (name) {
    case "first-child":
      return (element) => element.nth === 1;
    case "last-child":
      return (element) => fromEnd(element) === 1;
    case "only-child":
      return (element) => element.nth === 1 && fromEnd(element) === 1;
    case "first-of-type":
      return (element) => element.nthOfType === 1;
    case "last-of-type":
      return (element) => typeFromEnd(element) === 1;
    case "only-of-type":
      return (element) => element.nthOfType === 1 && typeFromEnd(element) === 1;
    case "nth-child":
      return counted((element) => element.nth);
    case "nth-last-child":
      return counted(fromEnd);
    case "nth-of-type":
      return counted((element) => element.nthOfType);
    case "nth-last-of-type":
      return counted(typeFromEnd);
    case "empty":
      return (element) => !element.content.length;
    case "root":
      return (element) => !element.parent;
    case "link":
    case "any-link":
      return (element) => element.tag === "a" && element.attributes.href !== undefined;
    default:
      throw new Error(`:${name} is not known`);
  }
}

/** `2n+1`, `odd`, `3`: whether a place is one of them. */
function nth(data: unknown): (place: number) => boolean {
  const text = typeof data === "string" ? data.toLowerCase().replace(/\s+/g, "") : "";
  const formula = text === "odd" ? "2n+1" : text === "even" ? "2n" : text;
  const read = /^(?:([+-]?\d{0,6})n)?([+-]?\d{1,6})?$/.exec(formula);
  if (!formula || !read) throw new Error("the places of :nth cannot be read");
  const sign = read[1];
  const a =
    sign === undefined ? 0 : sign === "" || sign === "+" ? 1 : sign === "-" ? -1 : Number(sign);
  const b = Number(read[2] ?? 0);
  return (place) => (a === 0 ? place === b : (place - b) % a === 0 && (place - b) / a >= 0);
}
