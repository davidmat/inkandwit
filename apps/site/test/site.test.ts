/**
 * The landing page (issue #198, decision 590). Turborepo builds it before `test` (turbo.json); these tests read the
 * built pages in `dist/` and then open them in Chromium for axe (WCAG 2.1 A and AA, which includes
 * contrast) in both colour schemes, on a phone and a desktop width. The request slip (decision
 * 810) is posted in Chromium under the site's own content security policy, to a stand-in for the
 * API.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LANGUAGES } from "@library/i18n/languages";
import { pageMessages } from "@library/i18n/page";
import { findSite, SITE_PAGES } from "@library/i18n/sources";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addresses, LISTED, robots, sitemap } from "../addresses";
import { CARD, cardHtml, lineOf } from "../card";
import { controllerOf, countryOf, EDGE, withController } from "../controller";
import { countryIn } from "../languages";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
/** Where the API sends a browser after the request slip: `REQUEST_PAGES` in the API. */
const ANSWERS = ["requested", "requests-closed", "request-again"];
const PAGES = [
  "index.html",
  "privacy.html",
  "terms.html",
  "support.html",
  "bot.html",
  "404.html",
  ...ANSWERS.map((name) => `${name}.html`),
];
const html = (page: string) => readFileSync(join(DIST, page), "utf8");
const repo = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");
/** The address of each environment's landing page and API, as the deploy has them. */
const DEPLOYED = (name: "site-url" | "api-url" | "web-url") =>
  [...repo(".github/workflows/deploy.yml").matchAll(new RegExp(`${name}: (https://\\S+)`, "g"))]
    .map((m) => m[1] as string)
    .sort();

describe("who answers for the data (decision 967)", () => {
  const named = {
    VITE_CONTROLLER_NAME: "Ada <A.> Byron & Lovelace",
    VITE_CONTACT_EMAIL: "ada@example.test",
  };

  it("is named by the deploy, escaped, with an address to write to", () => {
    for (const page of ["privacy.html", "terms.html", "support.html"]) {
      const text = withController(repo(`apps/site/${page}`), controllerOf(named));
      expect(text, page).toContain('<a href="mailto:ada@example.test">ada@example.test</a>');
      expect(text, page).not.toContain("<!-- controller");
      expect(text, page).not.toMatch(/no public (contact )?address/);
    }
    expect(withController("<!-- controller: who -->", controllerOf(named))).toContain(
      "is Ada &lt;A.&gt; Byron &amp; Lovelace, a private person and not a company, called the owner",
    );
    // What becomes of a letter is said where the address is, and only in the policy.
    const policy = (email: string) =>
      withController(
        repo("apps/site/privacy.html"),
        controllerOf({ ...named, VITE_CONTACT_EMAIL: email }),
      );
    // Cloudflare forwards the app's own domain and no other (decision 976).
    expect(policy("hello@inkandwit.app")).toContain("to the owner’s own mailbox");
    expect(policy("ada@example.test")).not.toContain("own mailbox");
    expect(policy("ada@example.test")).toContain("What you write there is used to answer you");
    expect(withController(repo("apps/site/privacy.html"), null)).not.toContain("own mailbox");
    expect(repo("apps/site/terms.html")).not.toContain("controller: letters");
  });

  it("is said without a name while the deploy gives none, or only half of it", () => {
    expect(controllerOf({})).toBeNull();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(controllerOf({ ...named, VITE_CONTACT_EMAIL: "" })).toBeNull();
    expect(controllerOf({ ...named, VITE_CONTACT_EMAIL: "no address" })).toBeNull();
    expect(warned).toHaveBeenCalledTimes(2);
    warned.mockRestore();
    // The pages as built here, where nothing is set.
    for (const page of ["privacy.html", "terms.html", "support.html"]) {
      expect(html(page), page).toMatch(/no public (contact )?address yet/);
      expect(html(page), page).not.toMatch(/<!-- controller|mailto:/);
    }
    expect(html("privacy.html")).toContain("the one person who runs inkandwit.app");
  });

  it("names the country whose law the terms are under, once the deploy gives it (decision 873)", () => {
    const terms = repo("apps/site/terms.html");
    for (const country of ["Belgium", "the Netherlands", "Côte d’Ivoire", "Timor-Leste"]) {
      expect(countryOf({ VITE_CONTROLLER_COUNTRY: ` ${country} ` }), country).toBe(country);
      const text = withController(terms, null, country);
      expect(text, country).toContain(
        `The law of ${country}, where the owner lives, applies to these terms.`,
      );
      expect(text, country).not.toContain("<!-- controller");
    }
    // A country names nobody, so it needs neither the name nor the address beside it.
    expect(controllerOf({ VITE_CONTROLLER_COUNTRY: "Belgium" })).toBeNull();

    expect(countryOf({})).toBeNull();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const slip of ["<b>Belgium</b>", "Belgium. Any court will do", "B3lgium", "x".repeat(61)])
      expect(countryOf({ VITE_CONTROLLER_COUNTRY: slip }), slip).toBeNull();
    expect(warned).toHaveBeenCalledTimes(4);
    warned.mockRestore();
    // The page as built here, where nothing is set: the rule, without the name.
    const built = html("terms.html");
    expect(built).toContain("The law of the country where the owner lives applies to these terms.");
    expect(built).toContain("These terms choose no court");
    expect(built).not.toContain("<!-- controller");
    // Only the terms speak of it.
    expect(repo("apps/site/privacy.html")).not.toContain("controller: law");
  });

  it("says on the landing page who runs it, from the same facts and no others (decision 1958)", () => {
    const landing = repo("apps/site/index.html");
    // The three places: under the cover, among the plain answers, and in the foot.
    for (const mark of ["runs", "owner", "foot"])
      expect(landing.match(new RegExp(`<!-- controller: ${mark} -->`, "g")), mark).toHaveLength(1);
    const written = (env: Record<string, string>) =>
      withController(landing, controllerOf(env), countryOf(env)).replace(/\s+/g, " ");
    // As it is read: without the edges of the words and the elements the facts stand in.
    const said = (env: Record<string, string>) =>
      written(env)
        .replaceAll(EDGE, "")
        .replace(/<span translate="no"[^>]*>([^<]*)<\/span>/g, "$1");

    const all = said({ ...named, VITE_CONTROLLER_COUNTRY: "the Netherlands" });
    expect(all).toContain("Free while it is small. Run by one person in the Netherlands.");
    expect(all).toContain(
      "One person, in the Netherlands: Ada &lt;A.&gt; Byron &amp; Lovelace, a private person and not a company.",
    );
    expect(all).toContain(
      "Ink&nbsp;&amp;&nbsp;Wit is run by one person in the Netherlands, for themself and its members.",
    );
    // The name is said once on this page, and the address not at all: the support page has it.
    expect(all.match(/Byron/g)).toHaveLength(1);
    expect(all).not.toMatch(/mailto:|example\.test/);
    expect(all).not.toContain("<!-- controller");

    // A country alone names nobody, and a name alone says no place.
    const country = said({ VITE_CONTROLLER_COUNTRY: "the Netherlands" });
    expect(country).toContain("Run by one person in the Netherlands.");
    expect(country).toContain("One person, in the Netherlands, and not a company.");
    expect(said(named)).toContain(
      "One person: Ada &lt;A.&gt; Byron &amp; Lovelace, a private person and not a company.",
    );

    // The page as built here, where nothing is set.
    const built = html("index.html").replace(/\s+/g, " ");
    expect(built).toContain("Free while it is small. Run by one person.</p>");
    expect(built).toContain("One person, and not a company.");
    expect(built).toContain("is run by one person, for themself and its members.");
    expect(built).not.toContain("<!-- controller");

    // For the other languages the words are a sentence of their own, between two edges, and a
    // fact stands in an element that no translation changes (decision 1964).
    const raw = written({ ...named, VITE_CONTROLLER_COUNTRY: "the Netherlands" });
    expect(raw).toContain(
      `Free while it is small. ${EDGE}Run by one person in <span translate="no" data-fact="country">the Netherlands</span>.${EDGE}`,
    );
    expect(raw).toContain('<span translate="no">Ada &lt;A.&gt; Byron &amp; Lovelace</span>');
  });

  it("gives the translations every sentence of a page, whatever the deploy names (decision 1964)", () => {
    const known = findSite();
    const country = { VITE_CONTROLLER_COUNTRY: "the Netherlands" };
    for (const page of SITE_PAGES)
      for (const env of [{}, named, country, { ...named, ...country }]) {
        const source = repo(`apps/site/${page}.html`);
        const said = pageMessages(withController(source, controllerOf(env), countryOf(env)));
        // A mark whose words the translations do not read would leave its paragraph in English.
        for (const text of said) expect(known.has(text), `${page}.html: ${text}`).toBe(true);
      }
  });

  it("leaves nothing of that in a page, and names a country in the page's language", () => {
    const built = [
      ...PAGES,
      ...LANGUAGES.flatMap(({ code }) => [`${code}/index.html`, `${code}/support.html`]),
    ];
    for (const page of built) expect(html(page), page).not.toMatch(/<!--\|-->|data-fact/);
    expect(countryIn("de", "the Netherlands")).toBe("Niederlande");
    expect(countryIn("fr", "Ireland")).toBe("Irlande");
    expect(countryIn("ja", "Ireland")).toBe("アイルランド");
    // One the build does not know by that name stays as the deploy wrote it.
    expect(countryIn("de", "Atlantis")).toBeNull();
    // Where a language puts no space between two sentences, none stands beside the deploy's words.
    for (const code of ["ja", "zh-Hans", "zh-Hant"]) {
      const page = html(`${code}/index.html`);
      expect(page.slice(page.indexOf("<body")), code).not.toMatch(/[。！？]\s+[^\s<]/);
    }
  });
});

describe("what the law asks the pages to say (milestone 20)", () => {
  it("has the privacy policy's parts", () => {
    const text = html("privacy.html");
    for (const id of [
      "controller",
      "why",
      "recipients",
      "transfers",
      "logs",
      "rights",
      "decisions",
      "contact",
    ])
      expect(text, id).toContain(`id="${id}"`);
    expect(text).toMatch(/standard contractual clauses/);
    expect(text).toMatch(/data protection authority/);
  });

  it("has the page that every request to another site names, linked from the policy (#1176)", () => {
    const named = repo("packages/schema/src/robot.ts").match(/\+https:\/\/inkandwit\.app(\/\w+)/);
    expect(named?.[1]).toBe("/bot");
    const text = html("bot.html");
    expect(text).toContain("User-agent: LibraryBot\nDisallow: /");
    expect(text).toMatch(/There is no public address yet/);
    expect(
      withController(
        repo("apps/site/bot.html"),
        controllerOf({ VITE_CONTROLLER_NAME: "Ada", VITE_CONTACT_EMAIL: "ada@example.test" }),
      ),
    ).toContain("mailto:ada@example.test");
    expect(html("privacy.html")).toContain('href="/bot"');
  });

  it("has the minimum age in the terms", () => {
    expect(html("terms.html")).toMatch(/must be 18 or older/);
  });
});

describe("built pages", () => {
  it.each(PAGES)("%s carries the commit, a title and no script", (page) => {
    const text = html(page);
    expect(text).toMatch(/<meta name="library-commit" content="[^"%]+"/);
    expect(text).toMatch(/<title>[^<]*Ink &amp; Wit[^<]*<\/title>/);
    expect(text).not.toMatch(/<script/i);
  });

  it.each(PAGES)("%s loads nothing from another origin", (page) => {
    // Links may go elsewhere; stylesheets, fonts, images and icons come from this site.
    const loaded = [...html(page).matchAll(/<(?:link|img|source)\b[^>]*>/g)]
      .map((m) => m[0])
      .filter((tag) => !/rel="(?:canonical|alternate)"/.test(tag))
      .flatMap((tag) => [...tag.matchAll(/\b(?:href|src|srcset)="([^"]+)"/g)].map((m) => m[1]));
    expect(loaded.length).toBeGreaterThan(0);
    for (const url of loaded) expect(url, url).toMatch(/^\//);
  });

  it.each(PAGES)("%s spells the name one way", (page) => {
    const text = html(page).replace(/<[^>]+>/g, " ");
    expect(text).not.toMatch(/Ink&amp;Wit|InkWit|Inkwit|Ink \+ Wit|Ink and Wit/);
  });

  it("asks a newcomer in first, on the cover and at the end (#785)", () => {
    const text = html("index.html");
    // Pink is the plain `.button`, and the cover has the one; the same way in at the end is blue,
    // and asking for an invitation, the second way, is paper.
    const buttons = [...text.matchAll(/class="(button[^"]*)"([^>]*)>\s*([^<]+?)\s*</g)].map((m) => [
      m[1],
      m[3],
      m[2]?.match(/href="[^"]*(\/sign-up)"/)?.[1],
    ]);
    expect(buttons).toEqual([
      ["button button-primary", "Create an account", "/sign-up"],
      ["button button-plate", "Create an account", "/sign-up"],
      ["button button-slip", "Send the request", undefined],
    ]);
    // Sign in is beside each, and in the foot.
    expect(text.match(/Already a member\? <a href="[^"]+">Sign in<\/a>/g)).toHaveLength(2);
    expect(text.indexOf('id="ask"')).toBeLessThan(text.indexOf('id="invitation"'));
  });

  it("writes no address of the app by hand: each environment leads to its own (decision 1484)", () => {
    for (const page of PAGES) {
      expect(repo(`apps/site/${page}`), page).not.toMatch(/members\.(stage\.)?inkandwit\.app/);
      // What the build put in, which is the local app here.
      expect(html(page), page).toContain('href="http://localhost:5173');
      expect(html(page), page).not.toMatch(/%VITE_/);
    }
    // The deploy gives the build the addresses it deploys and checks.
    const step = repo(".github/workflows/deploy-environment.yml").split(
      "- name: Build the landing page",
    )[1];
    expect(step).toContain("VITE_WEB_URL: ${{ inputs.web-url }}");
    expect(step).toContain("VITE_SITE_URL: ${{ inputs.site-url }}");
    expect(DEPLOYED("web-url")).toEqual([
      "https://members.inkandwit.app",
      "https://members.stage.inkandwit.app",
    ]);
  });

  it("says what there is, each once, and links the extension to its page in the store (#786)", () => {
    const text = html("index.html").replace(/\s+/g, " ");
    const store = addresses({}).VITE_EXTENSION_URL;
    expect(repo("apps/api/wrangler.jsonc")).toContain(store?.split("/").at(-1));
    expect(text).toContain(`<a href="${store}">Get the extension</a>`);
    expect(addresses({ VITE_EXTENSION_STORE_ID: "another" }).VITE_EXTENSION_URL).toMatch(
      /\/another$/,
    );
    for (const said of [
      /A site without a feed/g,
      /and for podcasts/g,
      /without a connection/g,
      /download everything you keep/g,
    ])
      expect(text.match(said), String(said)).toHaveLength(1);
    // The iPhone app is in no store yet (#656), so nothing promises it.
    expect(text).not.toMatch(/iPhone|App Store/);
  });

  it("says it in the words a stranger looks for, and claims nothing it cannot hold (decision 1957)", () => {
    const head = html("index.html").split("</head>")[0] ?? "";
    const text = (html("index.html").split("<body")[1] ?? "")
      .replace(/<svg[\s\S]*?<\/svg>/g, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ");
    // The jobs it does, in the words a search and a first glance go by. They are said where the
    // job is described: the title says what kind of place it is, which is none of them.
    for (const word of [/read later/, /RSS/, /highlight/i, /encyclopedia/i])
      expect(text, String(word)).toMatch(word);
    expect(head).toMatch(/<title>Ink &amp; Wit · A library with a Librarian</);
    expect(head).not.toMatch(/read later|read-later/i);
    // The name its first readers know the Encyclopedia by, once.
    expect(text.match(/LLM wiki/g)).toHaveLength(1);
    // The descriptor belongs to the lockup: a title or a preview that gave it would say nothing
    // of what this is (decision 1956).
    expect(head).not.toMatch(/(?:title|description)" content="[^"]*reading society/i);
    // What the Librarian is made of is said once, in plain words, with where to read more.
    expect(text.match(/AI models/g)).toHaveLength(1);
    expect(text).toMatch(/It can be wrong\./);
    // None of these is true, or ours to promise (decision 1959).
    expect(text).not.toMatch(
      /hosted in Europe|in the EU\b|GDPR|free forever|always free|never charge|personal knowledge/i,
    );
    expect(text.match(/open source/g)).toHaveLength(1);
    expect(text).toContain("The source is public to read, and is not open source.");
    expect(text.match(/free while/gi)).toHaveLength(2);
  });

  it("leads with what only the Librarian makes, each with its proof (decisions 1955 and 1958)", () => {
    const page = html("index.html");
    const text = page.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    // Under the cover: the kind of place, then what the Librarian makes of what is saved.
    expect(text).toContain(
      "Save what you read. The Librarian compiles it into an encyclopedia with a source for every sentence, shows where your sources disagree, and suggests what to read next. Your AI assistants can use all of it.",
    );
    // The Librarian's work comes before the member's, which every such place has.
    const bands = [...page.matchAll(/<section class="band[^"]*" aria-labelledby="([\w-]+)"/g)].map(
      (m) => m[1],
    );
    expect(bands).toEqual([
      "manifesto",
      "makes",
      "member",
      "labour",
      "building",
      "answers",
      "ask",
      "motto",
    ]);
    const band = (id: string) =>
      page.split(`aria-labelledby="${id}"`)[1]?.split("</section>")[0] ?? "";
    const parts = (id: string) =>
      [...band(id).matchAll(/<h3>(?:<span[^>]*>\d<\/span>)?\s*([^<]+)<\/h3>/g)].map((m) => m[1]);
    expect(parts("makes")).toEqual([
      "An encyclopedia of what you read",
      "Open to your assistants",
      "Where your sources disagree",
      "What to read next",
    ]);
    expect(parts("member")).toEqual(["Save", "Read", "Highlight"]);
    // What is claimed is shown: a page with its sources, and the board with a contradiction.
    const shown = (id: string) => [
      ...new Set([...band(id).matchAll(/\/screenshots\/([\w-]+?)--/g)].map((m) => m[1])),
    ];
    expect(shown("makes")).toEqual(["encyclopedia-page", "bulletin"]);
    expect(shown("member")).toEqual(["reader-highlight"]);
    // What an assistant may do is said with its limit, and leads to the guide.
    expect(band("makes")).toMatch(
      /href="https:\/\/docs\.inkandwit\.app\/assistants">Connect an assistant<\/a>/,
    );
    expect(band("makes").replace(/\s+/g, " ")).toContain(
      "It can archive nothing and delete nothing",
    );
    // Each is said once: the list of the other parts does not repeat them.
    expect([...band("building").matchAll(/<dt>([^<]+)<\/dt>/g)].map((m) => m[1])).toEqual([
      "Feeds",
      "Chat",
      "Writing desk",
      "In Chrome",
    ]);
    // The pictures are the ones the harness draws for the site.
    const shots = repo("apps/web/screens/site-shots.ts");
    for (const name of ["encyclopedia-page", "bulletin", "reader-highlight"])
      expect(shots, name).toContain(`file: "${name}"`);
  });

  it("answers what a newcomer asks, without a script, and leads to a guide that is there", () => {
    const text = html("index.html");
    const band = text.split('id="answers"')[1]?.split("</section>")[0] ?? "";
    const asked = [...band.matchAll(/<details>\s*<summary>([^<]+)<\/summary>/g)].map((m) => m[1]);
    expect(asked).toEqual([
      "Who runs it",
      "What it costs",
      "Where your library is kept",
      "If it ends, or you leave",
      "What is not here yet",
      "If you use something else",
    ]);
    // What the terms say, in their words: nothing more is promised here than there.
    expect(band).toMatch(/You would be told by e-mail before\s+it does\./);
    expect(html("terms.html").replace(/\s+/g, " ")).toContain(
      "is to end, members are told at their address before it does.",
    );
    const guides = [...band.matchAll(/https:\/\/docs\.inkandwit\.app\/([\w-]+)"/g)].map(
      (m) => m[1],
    );
    expect(guides).toEqual(["from-read-later", "from-readwise", "from-notebooklm"]);
    for (const guide of [...text.matchAll(/https:\/\/docs\.inkandwit\.app\/([\w-]+)"/g)].map(
      (m) => m[1],
    ))
      expect(repo(`docs/${guide}.md`), guide).toMatch(/^# /m);
  });

  it("shows a link with a card that says what the cover says (decision 1962)", () => {
    const landing = html("index.html");
    const line = landing.match(/<p class="entrance-what">([^<]+)<\/p>/)?.[1];
    // The card sets the line under the lockup, a sentence to a row.
    expect(lineOf(landing)).toEqual(["A library with a Librarian."]);
    expect(lineOf(landing).join(" ")).toBe(line);
    expect(lineOf('<p class="entrance-what">One. Two.</p>')).toEqual(["One.", "Two."]);
    // It is made from the page: its lockup, its line and its stylesheet, and no way in.
    const card = cardHtml(landing);
    expect(card).toContain(
      '<p class="lockup-small lockup-descriptor">An independent reading society</p>',
    );
    expect(card).toContain('<p class="card-line"><span>A library with a Librarian.</span></p>');
    expect(card).toMatch(/<link rel="stylesheet" href="\/assets\/[\w.-]+\.css" \/>/);
    expect(card).not.toMatch(/<script|class="stamp|class="button/);
    // Who cannot see it is told all that is on it, on every page that describes it.
    const alt = `Ink &amp; Wit. An independent reading society. Read widely. Think for yourself. Est. 2026, Sapere aude. ${line}`;
    const described = PAGES.filter((page) => html(page).includes("og:image:alt"));
    expect(described).toEqual([
      "index.html",
      "privacy.html",
      "terms.html",
      "support.html",
      "bot.html",
    ]);
    for (const page of described) expect(html(page), page).toContain(`content="${alt}"`);
    // The picture is the size the pages say it is.
    const png = readFileSync(join(DIST, "og.png"));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([CARD.width, CARD.height]);
    for (const page of described) {
      expect(html(page), page).toContain(`og:image:width" content="${CARD.width}"`);
      expect(html(page), page).toContain(`og:image:height" content="${CARD.height}"`);
    }
  });

  it("has a sitemap of the pages that may be found, under the site's own address (#789)", () => {
    const site = "http://localhost:5175";
    expect(readFileSync(join(DIST, "sitemap.xml"), "utf8")).toBe(sitemap(site));
    expect(readFileSync(join(DIST, "robots.txt"), "utf8")).toBe(robots(site));
    for (const path of LISTED) expect(sitemap(site)).toContain(`<loc>${site}${path}</loc>`);
    const listed = PAGES.filter((page) => !html(page).includes('content="noindex"')).map(
      (page) => `/${page.replace(/(index)?\.html$/, "")}`,
    );
    // Each language has the title page and the support page of its own; the legal ones are English.
    const own = LANGUAGES.flatMap(({ code }) => [`/${code}/`, `/${code}/support`]);
    expect([...listed, ...own].sort()).toEqual([...LISTED].sort());
  });

  it("answers the commonest troubles, each with its guide (#788)", () => {
    const text = html("support.html");
    const answers = [...text.matchAll(/<li>\s*<strong>[\s\S]*?<\/li>/g)].map((m) => m[0]);
    expect(answers.length).toBeGreaterThanOrEqual(6);
    expect(answers.length).toBeLessThanOrEqual(10);
    for (const answer of answers) {
      const guide = answer.match(/https:\/\/docs\.inkandwit\.app\/([\w-]+)"/)?.[1];
      expect(guide, answer).toBeTruthy();
      expect(repo(`docs/${guide}.md`), guide).toMatch(/^# /m);
    }
    const chrome = text.split('id="chrome"')[1] ?? "";
    expect(chrome).toMatch(
      /The button shows a[\s\S]*not what you saw[\s\S]*highlights do not show/,
    );
  });

  it("asks for an invitation with one plain form, posted to the API", () => {
    const text = html("index.html");
    const forms = [...text.matchAll(/<form\b[^>]*>/g)].map((m) => m[0]);
    expect(forms).toHaveLength(1);
    expect(forms[0]).toContain('method="post"');
    // The build put the API's address in: a local one here, the environment's in a deploy.
    expect(forms[0]).toMatch(/action="https?:\/\/[^"%]+\/invite-requests"/);
    // An address, a line, and the field no person sees. Nothing else is sent.
    const fields = [...text.matchAll(/<(?:input|textarea|select)\b[^>]*\bname="([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect(fields).toEqual(["language", "email", "words", "website"]);
    expect(text).toMatch(/<input[^>]*name="email"[^>]*required/);
    expect(text).toMatch(/<input[^>]*name="words"[^>]*maxlength="200"/);
    expect(text).toContain('id="ask"');
    for (const page of PAGES.filter((name) => name !== "index.html"))
      expect(html(page), page).not.toMatch(/<form|<input/);
  });

  it("has the pages the API answers the form with, kept out of search engines", () => {
    const api = repo("apps/api/src/invite-requests.ts");
    const answers = [
      ...(api.match(/REQUEST_PAGES = \{[\s\S]*?\} as const/)?.[0] ?? "").matchAll(
        /: "\/([\w-]+)"/g,
      ),
    ].map((m) => m[1]);
    expect(answers.sort()).toEqual([...ANSWERS].sort());
    for (const name of ANSWERS) {
      expect(existsSync(join(DIST, `${name}.html`)), name).toBe(true);
      expect(html(`${name}.html`), name).toContain('<meta name="robots" content="noindex" />');
    }
    // The way back from "try again" is the slip itself.
    expect(html("request-again.html")).toContain('href="/#invitation"');
  });

  it("lets the form post to the API of each environment and to nowhere else", () => {
    const allowed = CSP?.match(/form-action ([^;]+)/)?.[1]?.split(" ") ?? [];
    expect(allowed.sort()).toEqual(["'self'", ...DEPLOYED("api-url")].sort());
    // The API takes the form from its own environment's landing page only.
    const config = repo("apps/api/wrangler.jsonc");
    const origins = [...config.matchAll(/"SITE_ORIGIN": "(https:[^"]+)"/g)].map((m) => m[1]);
    expect(origins.sort()).toEqual(DEPLOYED("site-url"));
  });

  it("every picture the page names was drawn", () => {
    const named = new Set(
      [...html("index.html").matchAll(/\/screenshots\/[\w.-]+\.png/g)].map((m) => m[0]),
    );
    expect(named.size).toBeGreaterThan(0);
    for (const path of named) expect(existsSync(join(DIST, path)), path).toBe(true);
  });

  it("sends a content security policy and inlines nothing it would block", () => {
    expect(CSP).toMatch(/default-src 'none'/);
    const css = readdirSync(join(DIST, "assets")).filter((f) => f.endsWith(".css"));
    for (const file of [...PAGES, ...css.map((f) => `assets/${f}`)])
      expect(readFileSync(join(DIST, file), "utf8"), file).not.toContain("data:");
  });

  it("links to the privacy page, the terms and the docs", () => {
    const text = html("index.html");
    expect(text).toContain('href="/privacy"');
    // Every page's foot leads to them and to the support page, which the App Store names.
    for (const page of PAGES) {
      expect(html(page), page).toContain('href="/privacy"');
      expect(html(page), page).toContain('href="/terms"');
      expect(html(page), page).toContain('href="/support"');
    }
    expect(text).toContain("https://docs.inkandwit.app/");
    expect(text).not.toContain("davidmat.github.io");
  });
});

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".css": "text/css",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ico": "image/x-icon",
};

/** A header from public/_headers, as the deployed site sends it on every page. */
const header = (name: string) =>
  readFileSync(join(DIST, "_headers"), "utf8").match(new RegExp(`${name}: (.+)`))?.[1];
const CSP = header("Content-Security-Policy");
const REFERRER = header("Referrer-Policy");

it("may be framed by nobody, and is asked for over HTTPS alone (decision 1085)", () => {
  expect(CSP).toContain("default-src 'none'");
  expect(CSP).toContain("frame-ancestors 'none'");
  expect(header("X-Content-Type-Options")).toBe("nosniff");
  expect(header("Strict-Transport-Security")).toBeTruthy();
  // What the site never uses is refused, by names browsers know (#789).
  expect(header("Permissions-Policy")?.split(", ").sort()).toEqual([
    "camera=()",
    "display-capture=()",
    "geolocation=()",
    "microphone=()",
    "payment=()",
    "usb=()",
  ]);
});

/**
 * Serves dist/ as Workers static assets would: /privacy is privacy.html, unknown is 404.html, and
 * every answer carries the content security policy and the referrer policy. `api` stands in for
 * the API the request slip posts to: the page's form and the policy name it in place of theirs.
 */
function serve(api?: { origin: string; allowed: boolean }): Promise<Server> {
  const policy = api?.allowed
    ? CSP?.replace(/form-action [^;]+/, `form-action 'self' ${api.origin}`)
    : CSP;
  const server = createServer((req, res) => {
    let path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/") path = "/index.html";
    if (!extname(path)) path += ".html";
    const found = existsSync(join(DIST, path));
    const file = join(DIST, found ? path : "404.html");
    res.writeHead(found ? 200 : 404, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      ...(policy ? { "content-security-policy": policy } : {}),
      ...(REFERRER ? { "referrer-policy": REFERRER } : {}),
    });
    const body = readFileSync(file);
    res.end(
      api && extname(file) === ".html"
        ? body
            .toString("utf8")
            .replace(/action="[^"]+\/invite-requests"/, `action="${api.origin}/invite-requests"`)
        : body,
    );
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const originOf = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

describe("accessibility", () => {
  const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  let server: Server;
  let browser: Browser;
  let origin: string;

  beforeAll(async () => {
    server = await serve();
    origin = originOf(server);
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
    browser = await chromium.launch(executablePath ? { executablePath } : {});
  });

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  const ROUTES = [
    "/",
    "/privacy",
    "/terms",
    "/support",
    "/bot",
    "/not-a-page",
    ...ANSWERS.map((name) => `/${name}`),
  ];

  it.each(ROUTES)("%s loads under its content security policy", async (path) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const blocked: string[] = [];
    page.on("console", (m) => {
      if (/Content Security Policy/i.test(m.text())) blocked.push(m.text());
    });
    try {
      await page.goto(origin + path);
      await page.evaluate(() => document.fonts.ready);
      // Every picture is asked for, those far down too, and has come or was refused. A wait for a
      // quiet network ran out of its 30 seconds on a busy runner (#1222).
      await page.evaluate(() =>
        Promise.all(
          [...document.images].map((image) => {
            image.loading = "eager";
            return image.decode().catch(() => {});
          }),
        ),
      );
      expect(blocked).toEqual([]);
      // The faces came from this site: Spectral is drawn, not a fallback.
      expect(await page.evaluate(() => document.fonts.check("16px Spectral"))).toBe(true);
    } finally {
      await page.close();
    }
  });

  // The review of December 2026 (#392): the cover named the society and its motto, and the first
  // plain words on what Ink & Wit is came 1,057 pixels down a desktop's page.
  it.each([
    { name: "a phone", width: 390, height: 844 },
    { name: "a desktop", width: 1280, height: 800 },
  ])(
    "says what it is on the first screen of $name, before the way in",
    async ({ width, height }) => {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
      try {
        await page.goto(origin);
        await page.evaluate(() => document.fonts.ready);
        const what = page.locator(".entrance-what");
        expect(await what.textContent()).toBe("A library with a Librarian.");
        const box = (await what.boundingBox()) as { y: number; height: number };
        expect(box.y + box.height).toBeLessThan(height);
        // It is read before the line on how to get in, and after the lockup, which it is no part of.
        const order = await page.evaluate(() => {
          const top = (selector: string) =>
            (document.querySelector(selector) as Element).getBoundingClientRect().top;
          return [top(".lockup-motto"), top(".entrance-what"), top(".entrance a")];
        });
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        expect(await page.locator(".lockup .entrance-what").count()).toBe(0);
        // It is text in the page's ink, not the quiet ink of the line under it.
        const inks = await page.evaluate(() => [
          getComputedStyle(document.querySelector(".entrance-what") as Element).color,
          getComputedStyle(document.querySelector(".entrance") as Element).color,
        ]);
        expect(inks[0]).not.toBe(inks[1]);
      } finally {
        await page.close();
      }
    },
  );

  // The words under the cover grew (decision 1955), and a cover takes what its screen leaves: on a
  // short phone the stamp lay across "society" before that, and on a tall one after it.
  it.each([
    { width: 320, height: 568 },
    { width: 390, height: 664 },
    { width: 390, height: 844 },
    { width: 430, height: 932 },
    { width: 600, height: 900 },
    { width: 1280, height: 800 },
  ])("the stamp covers no word of the lockup at $width by $height", async ({ width, height }) => {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
    try {
      await page.goto(origin);
      await page.evaluate(() => document.fonts.ready);
      const gap = await page.evaluate(() => {
        const stamp = (document.querySelector(".stamp") as Element).getBoundingClientRect();
        const words = document.createRange();
        words.selectNodeContents(document.querySelector(".lockup-descriptor") as Element);
        const box = words.getBoundingClientRect();
        // The stamp is a disc: how far from its edge is the nearest point of the words?
        const x = stamp.left + stamp.width / 2;
        const y = stamp.top + stamp.height / 2;
        const dx = Math.max(box.left - x, 0, x - box.right);
        const dy = Math.max(box.top - y, 0, y - box.bottom);
        return Math.hypot(dx, dy) - stamp.width / 2;
      });
      expect(gap).toBeGreaterThan(4);
    } finally {
      await page.close();
    }
  });

  it("opens an answer at a press or a key, with no script on the page", async () => {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    try {
      await page.goto(origin);
      const costs = page.locator("details", { hasText: "What it costs" });
      const answer = costs.locator("p");
      expect(await answer.isVisible()).toBe(false);
      await costs.locator("summary").click();
      expect(await answer.isVisible()).toBe(true);
      expect(await answer.textContent()).toMatch(/^\s*Nothing, while it is small\./);
      // The keyboard reaches a question and opens it, and the ring shows where it is.
      const kept = page.locator("details", { hasText: "Where your library is kept" });
      await kept.locator("summary").focus();
      await page.keyboard.press("Enter");
      expect(await kept.locator("p").isVisible()).toBe(true);
      expect(await costs.locator("summary").getAttribute("role")).toBeNull();
    } finally {
      await context.close();
    }
  });

  // David chose it on 1 January 2027 (#799, decision 1483): the cover stays loud, the rest is quiet.
  it.each(
    [390, 1440].flatMap((width) =>
      (["light", "dark"] as const).map((scheme) => ({ width, scheme })),
    ),
  )("is quiet under its cover at $width px in $scheme", async ({ width, scheme }) => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: scheme });
    try {
      await page.goto(origin);
      await page.evaluate(() => document.fonts.ready);
      // The wordmark prints once as the page loads. Then nothing is left to move.
      await page.waitForFunction(() => document.getAnimations().length === 0);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 2));
      const seen = await page.evaluate(() => {
        const all = [...document.querySelectorAll("body *")];
        const style = (e: Element) => getComputedStyle(e);
        const pinks = new Set(["rgb(255, 127, 182)"]);
        return {
          moving: document.getAnimations().length,
          tall: document.documentElement.scrollHeight,
          shadowed: all.filter((e) => style(e).textShadow !== "none").length,
          largest: Math.max(
            ...[...document.querySelectorAll("main h2, main h3")].map((e) =>
              Number.parseFloat(style(e).fontSize),
            ),
          ),
          flooded: [...document.querySelectorAll("main section")]
            .filter((e) => style(e).backgroundColor !== "rgba(0, 0, 0, 0)")
            .map((e) => e.getAttribute("aria-labelledby")),
          pink: [
            ...new Set(
              all.filter((e) => pinks.has(style(e).backgroundColor)).map((e) => e.classList[0]),
            ),
          ],
        };
      });
      expect(seen.moving).toBe(0);
      expect(seen.tall).toBeLessThan(8000);
      expect(seen.shadowed).toBe(0);
      expect(seen.largest).toBeLessThanOrEqual(width < 720 ? 36 : 64);
      expect(seen.flooded).toEqual(["manifesto"]);
      // The cover's button and the steps' numbers.
      expect(seen.pink).toEqual(["button", "step-no"]);
    } finally {
      await page.close();
    }
  });

  const cases = ROUTES.flatMap((path) =>
    (["light", "dark"] as const).flatMap((scheme) =>
      [390, 1440].map((width) => ({ path, scheme, width })),
    ),
  );

  it.each(cases)("$path in $scheme at $width px passes axe", async ({ path, scheme, width }) => {
    // axe is injected as an inline script, which the page's own policy would refuse.
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      colorScheme: scheme,
      bypassCSP: true,
    });
    try {
      const response = await page.goto(origin + path);
      expect(response?.status()).toBe(path === "/not-a-page" ? 404 : 200);
      await page.evaluate(() => document.fonts.ready);
      await page.addScriptTag({ content: AXE });
      const found = await page.evaluate(async () => {
        const axe = (window as unknown as { axe: { run: (...a: unknown[]) => Promise<Result> } })
          .axe;
        interface Result {
          violations: { id: string; nodes: { target: string[] }[] }[];
        }
        const result = await axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
        });
        return result.violations.flatMap((v) => v.nodes.map((n) => `${v.id} ${n.target}`));
      });
      expect(found).toEqual([]);
      // Nothing is wider than the screen.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
    } finally {
      await page.close();
    }
  });
});

describe("the request slip in a browser", () => {
  let browser: Browser;
  /** What the stand-in for the API was sent, and the page of the site it answers with. */
  const posts: { origin: string | undefined; type: string | undefined; fields: URLSearchParams }[] =
    [];
  let answer = "/requested";
  let site: Server;
  let strict: Server;
  let api: Server;

  beforeAll(async () => {
    // The API as the form meets it: it reads the post and sends the browser to a page of the
    // site that posted, with 303, as apps/api/src/invite-requests.ts does.
    api = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        posts.push({
          origin: req.headers.origin,
          type: req.headers["content-type"],
          fields: new URLSearchParams(body),
        });
        res.writeHead(303, { location: new URL(answer, req.headers.origin).toString() });
        res.end();
      });
    });
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
    site = await serve({ origin: originOf(api), allowed: true });
    strict = await serve({ origin: originOf(api), allowed: false });
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
    browser = await chromium.launch(executablePath ? { executablePath } : {});
  });

  afterAll(async () => {
    await browser?.close();
    for (const server of [site, strict, api]) server?.close();
  });

  it("is posted without a script, under the site's policy, and lands on the answer's page", async () => {
    posts.length = 0;
    answer = "/requested";
    // No script runs on the page: the browser is told to run none, and the form still works.
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    try {
      // Where the support page and the answers lead for it.
      await page.goto(`${originOf(site)}/#invitation`);
      // A person meets two fields. The third is not shown and is not reached by Tab.
      expect(await page.locator("#request-website").isVisible()).toBe(false);
      await page.getByLabel("Your e-mail address").fill("ada@example.test");
      await page.getByLabel("A line about you").fill("A friend of Grace.");
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe(
        "Send the request",
      );
      await page.getByRole("button", { name: "Send the request" }).click();
      await page.waitForURL(`${originOf(site)}/requested`);
      expect(await page.getByRole("heading", { level: 1 }).textContent()).toBe(
        "Your request is in.",
      );
    } finally {
      await context.close();
    }
    expect(posts).toHaveLength(1);
    // The API takes the form only from the landing page, which the browser names in Origin; a
    // referrer policy that withheld it would have every request refused.
    expect(posts[0]?.origin).toBe(originOf(site));
    expect(posts[0]?.type).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(posts[0]?.fields ?? [])).toEqual({
      email: "ada@example.test",
      words: "A friend of Grace.",
      website: "",
      language: "en",
    });
  });

  it.each([
    ["/requests-closed", "Not taking requests now."],
    ["/request-again", "That did not go through."],
  ])("lands on %s when the API answers so", async (path, heading) => {
    answer = path;
    const page = await browser.newPage();
    try {
      await page.goto(`${originOf(site)}/#invitation`);
      await page.getByLabel("Your e-mail address").fill("ada@example.test");
      await page.getByRole("button", { name: "Send the request" }).click();
      await page.waitForURL(originOf(site) + path);
      expect(await page.getByRole("heading", { level: 1 }).textContent()).toBe(heading);
    } finally {
      await page.close();
    }
  });

  it("is not sent without an address: the browser asks for one", async () => {
    posts.length = 0;
    const page = await browser.newPage();
    try {
      await page.goto(`${originOf(site)}/#invitation`);
      await page.getByRole("button", { name: "Send the request" }).click();
      await page.getByLabel("Your e-mail address").fill("not an address");
      await page.getByRole("button", { name: "Send the request" }).click();
      await page.waitForTimeout(300);
      expect(new URL(page.url()).pathname).toBe("/");
    } finally {
      await page.close();
    }
    expect(posts).toEqual([]);
  });

  it("goes to no host the policy does not name", async () => {
    // The same page under the policy as deployed, which names the real API hosts and not this
    // stand-in: the browser refuses to post the form there.
    posts.length = 0;
    const page = await browser.newPage();
    const blocked: string[] = [];
    page.on("console", (m) => {
      if (/form-action/i.test(m.text())) blocked.push(m.text());
    });
    try {
      await page.goto(`${originOf(strict)}/#invitation`);
      await page.getByLabel("Your e-mail address").fill("ada@example.test");
      // The click starts a navigation that the policy stops, so there is none to wait for.
      await page.getByRole("button", { name: "Send the request" }).click({ noWaitAfter: true });
      await page.waitForTimeout(500);
      expect(new URL(page.url()).pathname).toBe("/");
      expect(blocked.length).toBeGreaterThan(0);
    } finally {
      await page.close();
    }
    expect(posts).toEqual([]);
  });
});
