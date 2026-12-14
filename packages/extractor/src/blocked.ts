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
 * Each wall is a set of plain tests, never one pattern with `[\s\S]*` between two tokens: such a
 * pattern backtracks quadratically on a page that repeats the first token without the second
 * (#252).
 */
const WALLS: { vendor: string; test: (html: string) => boolean }[] = [
  { vendor: "DataDome", test: (html) => /captcha-delivery\.com|title="DataDome/i.test(html) },
  {
    vendor: "Cloudflare",
    test: (html) =>
      /<title>\s*(?:Just a moment\.\.\.|Attention Required! \| Cloudflare)\s*<\/title>|window\._cf_chl_opt|cf-browser-verification/i.test(
        html,
      ),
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
 * skipped to their closing tag (or the end, as a browser does with an unclosed `<script>`).
 */
export function visibleText(html: string): string {
  const lower = asciiLower(html);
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
      const close = lower.indexOf(`</${name}`, at);
      if (close < 0) break;
      const closeEnd = html.indexOf(">", close);
      at = closeEnd < 0 ? html.length : closeEnd + 1;
    }
  }
  return text.replace(/\s+/g, " ").trim();
}

/** The bot-protection vendor whose wall this page is, or null for a real page. */
export function botWall(html: string): string | null {
  if (visibleText(html).length > MAX_WALL_TEXT) return null;
  return WALLS.find((wall) => wall.test(html))?.vendor ?? null;
}
