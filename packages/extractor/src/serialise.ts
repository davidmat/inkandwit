/**
 * A page as the browser shows it, for the Chrome extension and the iPhone app's share sheet
 * (decision 11). It runs in the page, so it imports nothing but a constant.
 */
import { MAX_PAGE_HTML } from "@library/schema/inline";

/** Captures above this size drop their scripts and styles (the API accepts up to 20 MB). */
const MAX_CAPTURE = 15_000_000;

function openShadowRoots(root: ParentNode, found: ShadowRoot[] = []): ShadowRoot[] {
  for (const el of Array.from(root.querySelectorAll("*"))) {
    if (el.shadowRoot) {
      found.push(el.shadowRoot);
      openShadowRoots(el.shadowRoot, found);
    }
  }
  return found;
}

/** A tag's attributes, quoted as a browser writes them or as a page's author did (`<noscript>`). */
const ATTRIBUTES = /\s+([^\s=>"'/]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?/g;
const IN_TAG = `(?:[^"'>]|"[^"]*"|'[^']*')*`;
/**
 * What is looked at in a page's HTML: a comment, an element whose text is not read as HTML, or a
 * tag. Everywhere else a browser writes `<` as `&lt;`, so the HTML need not be parsed again.
 */
const PARTS = new RegExp(
  `<!--[\\s\\S]*?-->|<(script|style|textarea|noscript|iframe|noframes|noembed|xmp)\\b(${IN_TAG})>([\\s\\S]*?)</\\1\\s*>|<([a-z][^\\s>/]*)(${IN_TAG})>`,
  "gi",
);

/** What `botWall` knows a bot check by in its scripts: without them the check would be saved. */
const WALL_SCRIPTS =
  /captcha-delivery\.com|_cf_chl_opt|_pxAppId|_Incapsula_Resource|awsWafCookieDomainList|AwsWafIntegration/i;

/**
 * The scripts the extractor reads, and no other: a page's description of itself (JSON-LD), TeX
 * beside a formula, YouTube's player, a gist and a chart of Datawrapper, which are known by their
 * address alone, and a bot check's own.
 */
function isRead(attributes: string, text: string): boolean {
  return (
    /\stype\s*=\s*["']?(?:application\/ld\+json|math\/)/i.test(attributes) ||
    /\ssrc\s*=\s*["']?(?:https?:)?\/\/(?:gist\.github\.com|datawrapper\.dwcdn\.net)\//i.test(
      attributes,
    ) ||
    /ytInitialPlayerResponse["'\]]*\s*[=:]\s*\{/.test(text) ||
    WALL_SCRIPTS.test(attributes) ||
    WALL_SCRIPTS.test(text)
  );
}

/**
 * The page without what the reader never uses (decision 1481): a site's own scripts, which can
 * hold its data about the account, comments, what stands in a form's fields, and nonces.
 */
export function withoutUnread(html: string): string {
  return html.replace(PARTS, (part, raw, rawAttributes, text, tag, attributes, at: number) => {
    const name = ((raw ?? tag) as string | undefined)?.toLowerCase();
    // A comment can hold a script, or what a server wrote about the visit.
    if (!name) return "";
    // A box of an article's own code (react-simple-code-editor) lies over the `<pre>` that shows
    // it; any other holds what somebody was writing.
    if (name === "textarea") return html.slice(Math.max(0, at - 6), at) === "</pre>" ? part : "";
    if (name === "script" && !isRead(rawAttributes, text)) return "";
    const kept = ((raw ? rawAttributes : attributes) as string).replace(
      ATTRIBUTES,
      (attribute: string, key: string) => {
        const which = key.toLowerCase();
        return which === "nonce" || (which === "value" && name === "input") ? "" : attribute;
      },
    );
    if (!raw) return `<${tag}${kept}>`;
    const inner = name === "noscript" ? withoutUnread(text) : text;
    return `<${raw}${kept}>${inner}</${raw}>`;
  });
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/**
 * The rendered document as HTML, without the extension's own interface and what the reader never
 * uses. A share sheet has little memory, so it asks for less than the API takes (`limit`).
 */
export function serialiseDocument(
  document: Document,
  exclude: Element | null,
  limit = MAX_PAGE_HTML,
): string | null {
  const parent = exclude?.parentNode ?? null;
  const next = exclude?.nextSibling ?? null;
  exclude?.remove();
  try {
    const root = document.documentElement;
    const inner = root.getHTML({
      serializableShadowRoots: true,
      shadowRoots: openShadowRoots(document),
    });
    const attributes = Array.from(root.attributes)
      .map((attr) => ` ${attr.name}="${escapeAttribute(attr.value)}"`)
      .join("");
    let html = `<!DOCTYPE html>\n<html${attributes}>${withoutUnread(inner)}</html>`;
    if (html.length > Math.min(limit, MAX_CAPTURE))
      html = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
    // Still too large: the page is saved by its address instead of failing (#267).
    return html.length > limit ? null : html;
  } finally {
    if (exclude && parent) parent.insertBefore(exclude, next);
  }
}
