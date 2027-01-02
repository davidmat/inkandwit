/**
 * The site in the other languages (decision 1920): the title page, the support page, the answers
 * to the request slip and the page for an address with none, each again under `/<language>/`. They
 * are made from the English pages as those are built, with the translations of `packages/i18n`, so
 * a page is written once. The privacy policy and the terms are in English alone: a translation of
 * those would be a second text to answer for.
 *
 * No script runs on the site and nothing chooses for a visitor: every page lists the languages at
 * its foot, and names its twins to search engines (`hreflang`).
 */
import { readCatalogue } from "@library/i18n/catalogue";
import { LANGUAGES, type Language, sitePath } from "@library/i18n/languages";
import { pageIn } from "@library/i18n/page";
import { SITE_PAGES } from "@library/i18n/sources";
import type { Plugin } from "vite";
import { COUNTRY, EDGE, escaped } from "./controller";

/** Where a page is, in English: `/`, `/support`. */
const addressOf = (page: string) => (page === "index" ? "/" : `/${page}`);
/** Pages a search engine may list, and so the ones that name their twins. */
const TWINS: readonly string[] = ["index", "support"];

const ENGLISH = { code: "en", name: "English" };

/** The list of languages at the foot of a page; the page's own is not a link. */
function menu(page: string, own: string): string {
  // A page that answers something, or is none, leads to the title page.
  const address = TWINS.includes(page) ? addressOf(page) : "/";
  const entries = [ENGLISH, ...LANGUAGES].map(({ code, name }) =>
    code === own
      ? `<li><span lang="${code}" aria-current="true">${name}</span></li>`
      : `<li><a href="${sitePath(code)}${address}" hreflang="${code}" lang="${code}">${name}</a></li>`,
  );
  return `<nav class="languages" aria-label="Languages"><ul>${entries.join("")}</ul></nav>`;
}

/** A built page with its list of languages, its twins named and the slip saying its language. */
function withLanguages(html: string, page: string, own: string, site: string): string {
  const twins = [ENGLISH, ...LANGUAGES].map(
    ({ code }) =>
      `<link rel="alternate" hreflang="${code}" href="${site}${sitePath(code)}${addressOf(page)}" />`,
  );
  twins.push(`<link rel="alternate" hreflang="x-default" href="${site}${addressOf(page)}" />`);
  return html
    .replace("</head>", TWINS.includes(page) ? `  ${twins.join("\n    ")}\n  </head>` : "</head>")
    .replace(/<\/div>\s*<\/footer>/, (end) => `${menu(page, own)}\n      ${end}`)
    .replace(
      /(<form class="request-slip"[^>]*>)/,
      `$1\n<input type="hidden" name="language" value="${own}" />`,
    );
}

/**
 * A country's name in a language, from its name in English as the deploy gives it ("Belgium", "the
 * Netherlands"), or null for one the build does not know by that name (decision 1964).
 */
export function countryIn(language: string, english: string): string | null {
  const names = new Intl.DisplayNames("en", { type: "region" });
  const wanted = english.replace(/^the\s+/i, "").toLowerCase();
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  for (const first of letters)
    for (const second of letters) {
      const code = first + second;
      if (names.of(code)?.toLowerCase() !== wanted) continue;
      return new Intl.DisplayNames(language, { type: "region" }).of(code) ?? null;
    }
  return null;
}

const EDGES = EDGE.replace("|", "\\|");

/**
 * What the deploy wrote into a page has done its work: the edges go, and a country is words again.
 * Japanese and Chinese put no space after a sentence, so where one ends beside an edge (`。`), the
 * space that stood between the deploy's words and the sentence next to them goes too.
 */
const settled = (html: string, country: (english: string) => string) =>
  html
    .replace(new RegExp(`([。！？])\\s+(?=${EDGES})`, "g"), "$1")
    .replace(new RegExp(`([。！？]${EDGES})\\s+`, "g"), "$1")
    .replaceAll(EDGE, "")
    .replace(COUNTRY, (_whole, english: string) => country(english));

/** An English page, as built, in another language. */
function translated(html: string, page: string, language: Language, site: string): string {
  const words = readCatalogue(language.code);
  const under = sitePath(language.code);
  const own = new Set(SITE_PAGES.map(addressOf));
  const said = pageIn(
    withLanguages(html, page, language.code, site),
    (text) => words[text] ?? text,
  );
  // The country in the page's language; one the build does not know stays as the deploy wrote it.
  return settled(said, (english) => {
    const name = countryIn(language.code, english);
    return name === null ? english : escaped(name);
  })
    .replace(
      '<html lang="en">',
      `<html lang="${language.code}"${language.rtl ? ' dir="rtl"' : ""}>`,
    )
    .replace(/<a [^>]*>/g, (link) =>
      /\shreflang=/.test(link)
        ? link
        : link.replace(/\shref="(\/[^"#]*)(#[^"]*)?"/, (whole, path: string, place = "") =>
            own.has(path) ? ` href="${under}${path}${place}"` : `${whole} hreflang="en"`,
          ),
    )
    .replace(
      /(<link rel="canonical" href="|<meta property="og:url" content=")(https:\/\/[^/"]+)/g,
      `$1$2${under}`,
    );
}

export const languagesPlugin = (): Plugin => ({
  name: "languages",
  enforce: "post",
  generateBundle: {
    order: "post",
    handler(_, bundle) {
      const site = process.env.VITE_SITE_URL as string;
      for (const page of SITE_PAGES) {
        const built = bundle[`${page}.html`];
        if (built?.type !== "asset") throw new Error(`${page}.html was not built`);
        const html = String(built.source);
        built.source = settled(withLanguages(html, page, "en", site), (english) => english);
        for (const language of LANGUAGES)
          this.emitFile({
            type: "asset",
            fileName: `${language.code}/${page}.html`,
            source: translated(html, page, language, site),
          });
      }
    },
  },
});
