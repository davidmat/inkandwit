/**
 * Bot walls: the page a site's bot protection serves instead of the article (a captcha, a
 * "checking your browser" interstitial, an access-denied page). Saving one as the item gives an
 * item called "nytimes.com" with a captcha for content, so the pipeline refuses it (decision 466).
 *
 * Only short pages count: the same vendors put their scripts on real pages too, so a page with
 * an article's worth of text is never a wall, whatever scripts it loads.
 */

/** Visible text above this many characters is a real page, never a wall. */
const MAX_WALL_TEXT = 1_500;

/**
 * The number Cloudflare gives a request, as its block page prints it. A site may write that page
 * in its own words and under its own title, but asks its reader to quote this (decision 1380).
 */
const RAY_ID = /\bRay ID\b\s*:?\s*[0-9a-f]{16}\b/i;

/**
 * Each wall is a set of plain tests, never one pattern with `[\s\S]*` between two tokens: such a
 * pattern backtracks quadratically on a page that repeats the first token without the second
 * (#252).
 */
const WALLS: { vendor: string; test: (html: string, text: string) => boolean }[] = [
  { vendor: "DataDome", test: (html) => /captcha-delivery\.com|title="DataDome/i.test(html) },
  {
    vendor: "Cloudflare",
    test: (html, text) =>
      /<title>\s*(?:Just a moment\.\.\.|Attention Required! \| Cloudflare)\s*<\/title>|window\._cf_chl_opt|cf-browser-verification/i.test(
        html,
      ) || RAY_ID.test(text),
  },
  {
    vendor: "HUMAN (PerimeterX)",
    test: (html) =>
      /px-captcha|Press &amp; Hold|Press & Hold/i.test(html) || after(html, "_pxappid", "captcha"),
  },
  { vendor: "Imperva", test: (html) => /_Incapsula_Resource|Incapsula incident ID/i.test(html) },
  { vendor: "AWS WAF", test: (html) => /awsWafCookieDomainList|AwsWafIntegration/i.test(html) },
  {
    vendor: "Akamai",
    test: (html) => {
      const title = /<title>\s*Access Denied\s*<\/title>/i.exec(html);
      return title !== null && asciiLower(html).includes("errors.edgesuite.net", title.index);
    },
  },
  {
    vendor: "Vercel",
    test: (html) => /<title>\s*Vercel Security Checkpoint\s*<\/title>/i.test(html),
  },
];

/**
 * The text with ASCII letters lowered and nothing else changed, so every index in it is the same
 * index in the text (`toLowerCase` makes "İ" two characters and shifts what follows).
 */
function asciiLower(text: string): string {
  return text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}

/** Whether `second` comes somewhere after the first `first` (both lower case). */
function after(html: string, first: string, second: string): boolean {
  const lower = asciiLower(html);
  const at = lower.indexOf(first);
  return at >= 0 && lower.includes(second, at + first.length);
}

/** Elements whose content is never shown. */
const HIDDEN = new Set(["script", "style", "noscript", "template"]);

/**
 * The page's visible text, read in one pass: tags are dropped and the content of hidden elements
 * skipped to their closing tag. One with no closing tag hides nothing but itself, so a stray tag
 * never makes a long article look like a wall.
 */
export function visibleText(html: string): string {
  const lower = asciiLower(html);
  // Names with no closing tag from some point on: a later search for one is never made again,
  // which keeps a page of many unclosed `<script>` tags linear.
  const unclosed = new Set<string>();
  const closing = (name: string, from: number): number => {
    if (unclosed.has(name)) return -1;
    for (
      let at = lower.indexOf(`</${name}`, from);
      at >= 0;
      at = lower.indexOf(`</${name}`, at + 1)
    ) {
      // `</script>` or `</script >`, never `</scripty>`.
      if (/[\s/>]/.test(lower.charAt(at + name.length + 2) || ">")) return at;
    }
    unclosed.add(name);
    return -1;
  };
  let text = "";
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open < 0) {
      text += html.slice(at);
      break;
    }
    text += `${html.slice(at, open)} `;
    const name = /^<([a-z]+)/.exec(lower.slice(open, open + 12))?.[1];
    const end = html.indexOf(">", open);
    if (end < 0) {
      text += html.slice(open);
      break;
    }
    at = end + 1;
    if (name && HIDDEN.has(name)) {
      // An element left open hides only its tag: a stray `<noscript>` must not hide an article.
      const close = closing(name, at);
      if (close < 0) continue;
      const closeEnd = html.indexOf(">", close);
      at = closeEnd < 0 ? html.length : closeEnd + 1;
    }
  }
  return text.replace(/\s+/g, " ").trim();
}

/** The bot-protection vendor whose wall this page is, or null for a real page. */
export function botWall(html: string): string | null {
  const text = visibleText(html);
  if (text.length > MAX_WALL_TEXT) return null;
  return WALLS.find((wall) => wall.test(html, text))?.vendor ?? null;
}

/**
 * The same for the text an extractor found on a page. A site may set its block page inside its
 * usual menus and footer, which make the whole page too long to be taken for a wall.
 */
export function blockedText(text: string): string | null {
  return text.length <= MAX_WALL_TEXT && RAY_ID.test(text) ? "Cloudflare" : null;
}

/** Whether a page says little enough to be a site's refusal and not an article. */
export function isShortPage(html: string): boolean {
  return visibleText(html).length <= MAX_WALL_TEXT;
}
