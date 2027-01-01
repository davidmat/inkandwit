/** robots.txt (RFC 9309), for the pages a feed is made from (decision 1015). */

/** The name this app reads pages under, as a robots.txt addresses it. */
export const ROBOT = "LibraryBot";

interface Rule {
  allow: boolean;
  path: string;
}

/**
 * Whether a robots.txt lets this robot read a page. The group that names the robot counts, else
 * the one for `*`; in it the longest rule that matches wins, and an allow wins a tie.
 */
export function robotsAllow(robots: string, address: string, robot = ROBOT): boolean {
  const url = new URL(address);
  const path = normal(url.pathname + url.search);
  if (url.pathname === "/robots.txt") return true;
  const groups = readGroups(robots);
  const rules = groups.get(robot.toLowerCase()) ?? groups.get("*") ?? [];
  let best: Rule | null = null;
  for (const rule of rules) {
    if (!matches(rule.path, path)) continue;
    const longer = best === null ? 1 : rule.path.length - best.path.length;
    if (longer > 0 || (longer === 0 && rule.allow)) best = rule;
  }
  return best?.allow ?? true;
}

/**
 * What of a robots.txt is about this robot, as a robots.txt of its own: `robotsAllow` says the
 * same of both. The rest of a file (other robots, sitemaps, comments) can be a hundred times as
 * long. Null when the rules alone are longer than `most` characters.
 */
export function robotsFor(robots: string, most: number, robot = ROBOT): string | null {
  const groups = readGroups(robots);
  const rules = groups.get(robot.toLowerCase()) ?? groups.get("*") ?? [];
  if (!rules.length) return "";
  const lines = new Set(rules.map(({ allow, path }) => `${allow ? "Allow" : "Disallow"}: ${path}`));
  const kept = ["User-agent: *", ...lines].join("\n");
  return kept.length > most ? null : kept;
}

/** The rules by robot. Groups that name the same robot are one. */
function readGroups(robots: string): Map<string, Rule[]> {
  const groups = new Map<string, Rule[]>();
  let names: string[] = [];
  let named = false;
  for (const line of robots.split(/\r\n?|\n/)) {
    const [, key = "", value = ""] = /^\s*([\w-]+)\s*:\s*([^#]*)/.exec(line) ?? [];
    const field = key.toLowerCase();
    if (field === "user-agent") {
      // Names one under another share the rules below them.
      if (!named) names = [];
      named = true;
      const name = value.trim().toLowerCase();
      names.push(name);
      if (!groups.has(name)) groups.set(name, []);
    } else if (field === "allow" || field === "disallow") {
      named = false;
      const path = normal(value.trim());
      // An empty rule matches nothing: `Disallow:` lets everything be read.
      if (path)
        for (const name of names) groups.get(name)?.push({ allow: field === "allow", path });
    }
  }
  return groups;
}

/** A path with its escapes written one way, so `%7Ejo` and `~jo` are the same. */
function normal(path: string): string {
  try {
    return encodeURI(decodeURI(path));
  } catch {
    return path;
  }
}

/** `*` is any run of characters, and `$` at the end is the path's end. Without a regular
 * expression, so a hostile file with many stars costs no more than its length. */
function matches(rule: string, path: string): boolean {
  const whole = rule.endsWith("$");
  const parts = (whole ? rule.slice(0, -1) : rule).split("*");
  const head = parts[0] as string;
  if (!path.startsWith(head)) return false;
  if (parts.length === 1) return !whole || path.length === head.length;
  let at = head.length;
  const last = parts.length - 1;
  for (let i = 1; i < last; i++) {
    const found = path.indexOf(parts[i] as string, at);
    if (found < 0) return false;
    at = found + (parts[i] as string).length;
  }
  const tail = parts[last] as string;
  return whole
    ? path.length - tail.length >= at && path.endsWith(tail)
    : path.indexOf(tail, at) >= 0;
}
