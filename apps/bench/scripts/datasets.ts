/**
 * Builds the bench's datasets from the repository (docs/test-bench.md, "Datasets"; decision 334):
 * one JSON file per workload in `dist/assets/datasets/`, served as the bench Worker's static
 * assets. Runs before every `wrangler dev` and `wrangler deploy` (wrangler.jsonc, `build`).
 *
 *   pnpm --filter @library/bench datasets
 *
 * It is bundled with esbuild first (the extractor it uses is not plain Node), so it may import
 * any workspace package.
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WORKLOADS } from "@library/ai";
import { REPAIR_INPUT_LIMIT, repairInput } from "@library/extractor/server";
import { parseFeed } from "@library/sources";
import { pageOutline } from "@library/sources/recipe";
import { fingerprints } from "../src/asked";
import type {
  AgentCase,
  BenchWorkload,
  Dataset,
  DecideCase,
  DescribeCase,
  EmbedCase,
  RecipeCase,
  RelateCase,
  RepairCase,
  SummariseCase,
  TranscribeCase,
  WatchCase,
  WebSearchCase,
} from "../src/cases";
import {
  JUDGE_VERSION,
  type JudgedWorkload,
  judgeMessages,
  type PlantedPair,
  type PlantedSet,
  RUBRICS,
} from "../src/judge";
import { comparableUrl } from "../src/scoring";

type Built = { [W in BenchWorkload]: Dataset<W> };

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

export interface Paths {
  corpus: string;
  /** Listing pages with their sites' feeds. */
  listings: string;
  /** The evaluation sets the bench took over (`apps/bench/data/sets`). */
  sets: string;
  /** The bench's own hand-made data (`apps/bench/data`). */
  data: string;
}

export function repositoryPaths(): Paths {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = join(here, "..", "..", "..");
  return {
    corpus: join(root, "corpus"),
    listings: join(root, "listing-corpus"),
    sets: join(root, "apps", "bench", "data", "sets"),
    data: join(root, "apps", "bench", "data"),
  };
}

function version(content: unknown): string {
  return createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 12);
}

function dataset<W extends BenchWorkload>(
  workload: W,
  description: string,
  shared: Dataset<W>["shared"],
  cases: Dataset<W>["cases"],
): Dataset<W> {
  // A judged workload's scores depend on the rubric too, so it is part of the version.
  const rubric =
    workload in RUBRICS
      ? { judge: JUDGE_VERSION, rubric: RUBRICS[workload as JudgedWorkload] }
      : {};
  return { workload, version: version({ shared, cases, ...rubric }), description, shared, cases };
}

// ---------------------------------------------------------------------------------------------
// Corpus pages

export interface Page {
  slug: string;
  url: string;
  category: string;
  /** The page's language from `<html lang>`, such as `en` or `fr`; `en` when it names none. */
  language: string;
  html: string;
  markdown: string;
  title: string;
}

export function readPage(corpus: string, slug: string): Page {
  const dir = join(corpus, slug);
  const meta = readJson<{ url: string; category: string }>(join(dir, "meta.json"));
  const html = readFileSync(join(dir, "source.html"), "utf8");
  const markdown = readFileSync(join(dir, "expected.md"), "utf8");
  const lang = /<html\b[^>]*\blang="([^"]+)"/i.exec(html)?.[1] ?? "en";
  const heading = /^#\s+(.+)$/m.exec(markdown)?.[1];
  const titleTag = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1];
  return {
    slug,
    url: meta.url,
    category: meta.category,
    language: lang.toLowerCase().split("-")[0] ?? "en",
    html,
    markdown,
    title: plain(heading ?? titleTag ?? slug),
  };
}

/** Markdown inline syntax and entities removed, whitespace collapsed. */
export function plain(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]/g, "")
    .replace(/\\([\\.#()[\]-])/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

// ---------------------------------------------------------------------------------------------
// summarise: the old set's 15 corpus pages, 9 more across languages and categories, two texts too
// long to send whole, and two with something of the member's own beside them

const SUMMARISE_PAGES = [
  "wikipedia-bloom-filter",
  "wikipedia-raft",
  "joel-test",
  "paulgraham-maker-schedule",
  "mdn-cors",
  "wikipedia-fr-tri-rapide",
  "wikipedia-it-algoritmo",
  "wikipedia-ja-sqlite",
  "wikipedia-nl-dijkstra",
];

/** Pages past the text a gist is written from (decision 1841), with what only their ends say. */
const LONG_PAGES: Record<string, string[]> = {
  "dwarkesh-karpathy-interview": ["education"],
  "gwern-spaced-repetition": ["spaced repetition"],
};

/** What is near a page in the member's library: about another thing, or about the same. */
const BESIDE: { slug: string; near: string[]; ties?: string[]; untied?: string[] }[] = [
  {
    slug: "paulgraham-maker-schedule",
    near: [
      "A passage they highlighted in “Sourdough at home”: “The starter is ready when it doubles within four hours.”",
      "A saved item: “A history of stencil duplicators”",
    ],
    untied: ["sourdough", "starter", "stencil"],
  },
  {
    slug: "wikipedia-raft",
    near: [
      "A passage they highlighted in “Paxos made simple”: “The Paxos algorithm, when presented in plain English, is very simple.”",
    ],
    ties: ["Paxos"],
  },
];

function summarise(paths: Paths): Dataset<"summarise"> {
  const old = readJson<{ cases: SummariseCase[] }>(join(paths.sets, "summarise.json")).cases;
  const added: SummariseCase[] = SUMMARISE_PAGES.map((slug) => {
    const page = readPage(paths.corpus, slug);
    return {
      id: slug,
      item: { title: page.title, url: page.url, type: "article", text: page.markdown },
      owner: { topics: [], recent: [] },
      expect: { language: page.language, mentions: [] },
    };
  });
  const more = [
    ...Object.entries(LONG_PAGES).map(([slug, mentions]) => ({
      slug,
      id: `${slug}-long`,
      mentions,
    })),
    ...BESIDE.map((c) => ({ ...c, id: `${c.slug}-beside`, mentions: [] })),
  ].map(({ slug, id, mentions, ...beside }): SummariseCase => {
    const page = readPage(paths.corpus, slug);
    const { near, ties, untied } = beside as Partial<(typeof BESIDE)[number]>;
    return {
      id,
      item: { title: page.title, url: page.url, type: "article", text: page.markdown },
      owner: { topics: [], recent: [], ...(near ? { near } : {}) },
      expect: {
        language: page.language,
        mentions,
        ...(ties ? { ties } : {}),
        ...(untied ? { untied } : {}),
      },
    };
  });
  return dataset(
    "summarise",
    "Corpus pages to summarise: the item's text is the page's expected Markdown. Scored on checks (valid reply, language, key points, no word on who the reader is, a tie to something of theirs only when it is about the same thing, phrases where given) and the judge.",
    null,
    [...old, ...added, ...more],
  );
}

// ---------------------------------------------------------------------------------------------
// repair: pages that fit one reply, scored on anchors (issue #78)

/**
 * Expected Markdown longer than this is left out: an answer has room for more
 * (`REPAIR_MAX_TOKENS`), and a longer page would say the same for a higher price.
 */
export const REPAIR_MAX_MARKDOWN = 10_000;
const REPAIR_CASES = 24;

/**
 * The lines a faithful conversion must contain: every heading, the first paragraph, and the first
 * line of every code block, each cut to 60 characters.
 */
export function repairAnchors(markdown: string): string[] {
  const anchors: string[] = [];
  let inCode = false;
  let codeStart = false;
  let paragraph = false;
  for (const raw of markdown.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```")) {
      inCode = !inCode;
      codeStart = inCode;
      continue;
    }
    if (inCode) {
      if (codeStart && line.length >= 8) anchors.push(line.slice(0, 60));
      if (line) codeStart = false;
      continue;
    }
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    if (heading?.[1]) {
      const text = plain(heading[1]);
      if (text.length >= 3) anchors.push(text.slice(0, 60));
      continue;
    }
    if (
      !paragraph &&
      line.length > 40 &&
      !/^([-*+>|]|\d+\.|!\[|<)/.test(line) &&
      !line.includes("$")
    ) {
      anchors.push(plain(line).slice(0, 60));
      paragraph = true;
    }
  }
  return [...new Set(anchors)].slice(0, 20);
}

function repair(paths: Paths, slugs: string[]): Dataset<"repair"> {
  const fitting = slugs
    .map((slug) => readPage(paths.corpus, slug))
    .filter(
      (page) =>
        page.category !== "discussion" &&
        page.markdown.length >= 1_500 &&
        page.markdown.length <= REPAIR_MAX_MARKDOWN &&
        repairAnchors(page.markdown).length >= 3 &&
        // A longer page is never sent (decision 1877).
        repairInput(page.html).length <= REPAIR_INPUT_LIMIT,
    );
  // Spread over the alphabetical list, so every category is in.
  const step = Math.max(1, fitting.length / REPAIR_CASES);
  const picked = Array.from(
    { length: Math.min(REPAIR_CASES, fitting.length) },
    (_, i) => fitting[Math.floor(i * step)] as Page,
  );
  const cases: RepairCase[] = picked.map((page) => ({
    id: page.slug,
    url: page.url,
    html: repairInput(page.html),
    anchors: repairAnchors(page.markdown),
  }));
  return dataset(
    "repair",
    "Corpus pages whose expected Markdown fits one reply (discussion threads left out, since the prompt says to drop comments), sent as the extractor sends them. Scored on anchors: headings, the first paragraph and the first line of each code block.",
    null,
    cases,
  );
}

// ---------------------------------------------------------------------------------------------
// transcribe: corpus paragraphs read aloud, and the old set's recordings

const SPOKEN_LANGUAGES = new Set(["en", "es"]);
const SPOKEN_CASES = 20;

/** Plain prose paragraphs of 200 to 450 characters: no code, tables, lists, math or links' URLs. */
export function spokenParagraphs(markdown: string): string[] {
  return markdown
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter((block) => !/^([#>|`-]|\d+\.|\*|!\[|<)/.test(block) && !/[$`|{}<>]|\n/.test(block))
    .map(plain)
    .filter(
      (text) =>
        text.length >= 200 &&
        text.length <= 450 &&
        /[.!?]$/.test(text) &&
        // Symbols a voice reads out in words of its own would count as errors.
        !/[=()[\]/\\_#@"“”%&+]/.test(text),
    );
}

function transcribe(paths: Paths, slugs: string[]): Dataset<"transcribe"> {
  const spoken: TranscribeCase[] = [];
  const pages = slugs
    .map((slug) => readPage(paths.corpus, slug))
    .filter((page) => SPOKEN_LANGUAGES.has(page.language) && page.category !== "documentation");
  // One paragraph a page, the Spanish pages first so both voices are tried.
  pages.sort((a, b) => Number(b.language === "es") - Number(a.language === "es"));
  for (const page of pages) {
    if (spoken.length >= SPOKEN_CASES) break;
    const paragraph = spokenParagraphs(page.markdown)[0];
    if (paragraph)
      spoken.push({
        id: page.slug,
        kind: "spoken",
        page: page.slug,
        language: page.language,
        text: paragraph,
      });
  }
  const recordings = readJson<{ cases: { id: string; url: string; mentions: string[] }[] }>(
    join(paths.sets, "transcribe.json"),
  ).cases.map((c): TranscribeCase => ({ ...c, kind: "recording" }));
  return dataset(
    "transcribe",
    "Corpus paragraphs read aloud by the voices in the BENCH configuration, scored on word error rate, and two public-domain recordings scored on phrases they say.",
    null,
    [...spoken, ...recordings],
  );
}

// ---------------------------------------------------------------------------------------------
// describe: figures with captions on corpus pages

const RASTER = /\.(png|jpe?g|webp)(\?.*)?$/i;
const DESCRIBE_CASES = 20;
const STOP = new Set(
  "about above after again against also among another because before being below between both could during each from have having here into itself more most other over same should some such than that their them then there these they this those through under until very were what when where which while with would your image source figure using used shows example".split(
    " ",
  ),
);

/** Up to four distinctive words of a caption a good description would use. */
export function captionKeywords(caption: string): string[] {
  const words = caption
    .replace(/\([^)]*\)/g, " ")
    .split(/[^\p{L}\p{N}-]+/u)
    .filter((w) => w.length >= 5 && !STOP.has(w.toLowerCase()));
  return [...new Set(words.map((w) => w.toLowerCase()))].slice(0, 4);
}

export function pageFigures(page: Page): { imageUrl: string; caption: string }[] {
  const figures: { imageUrl: string; caption: string }[] = [];
  for (const match of page.html.matchAll(/<figure\b[\s\S]*?<\/figure>/gi)) {
    const figure = match[0];
    const src = /<img\b[^>]*?\ssrc="([^"]+)"/i.exec(figure)?.[1]?.trim();
    const caption = /<figcaption[^>]*>([\s\S]*?)<\/figcaption>/i.exec(figure)?.[1];
    if (!src || !caption || src.startsWith("data:")) continue;
    const text = plain(caption.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " "));
    let imageUrl: string;
    try {
      imageUrl = new URL(src.replace(/&amp;/g, "&"), page.url).href;
    } catch {
      continue;
    }
    if (text.length < 40 || !RASTER.test(new URL(imageUrl).pathname)) continue;
    if (figures.some((f) => f.imageUrl === imageUrl)) continue;
    figures.push({ imageUrl, caption: text.slice(0, 400) });
  }
  return figures;
}

function describe(paths: Paths, slugs: string[]): Dataset<"describe"> {
  const perPage = slugs.map((slug) => {
    const page = readPage(paths.corpus, slug);
    return { page, figures: pageFigures(page) };
  });
  // Round-robin over the pages, so one page with many figures does not fill the set.
  const cases: DescribeCase[] = [];
  for (let round = 0; cases.length < DESCRIBE_CASES; round++) {
    const before = cases.length;
    for (const { page, figures } of perPage) {
      const figure = figures[round];
      if (!figure || cases.length >= DESCRIBE_CASES) continue;
      cases.push({
        id: `${page.slug}-${round + 1}`,
        page: page.slug,
        pageTitle: page.title,
        imageUrl: figure.imageUrl,
        caption: figure.caption,
        keywords: captionKeywords(figure.caption),
      });
    }
    if (cases.length === before) break;
  }
  return dataset(
    "describe",
    "Raster figures with captions on corpus pages, fetched once and kept. The model sees the image and the page's title, not the caption; scored on the caption's key words and the judge.",
    null,
    cases,
  );
}

// ---------------------------------------------------------------------------------------------
// websearch: pages a person remembers, and questions about a subject (#1055)

const WEBSEARCH_PAGES = [
  "martinfowler-circuit-breaker",
  "paulgraham-do-things-that-dont-scale",
  "joelonsoftware-leaky-abstractions",
  "lexi-lambda-parse-dont-validate",
  "kalzumeus-falsehoods-names",
  "go-errors-are-values",
  "jalammar-transformer",
  "brandur-idempotency-keys",
  "stratechery-aggregation",
  "use-the-index-luke-btree",
];

function websearch(paths: Paths): Dataset<"websearch"> {
  const cases: WebSearchCase[] = WEBSEARCH_PAGES.map((slug) => {
    const page = readPage(paths.corpus, slug);
    // The site's name with the title, as a person would search for a page they remember.
    const site = new URL(page.url).hostname.replace(/^www\./, "").split(".")[0] ?? "";
    return { id: slug, query: `${page.title} ${site}`, expectUrl: page.url };
  });
  const topics = readJson<{ cases: WebSearchCase[] }>(join(paths.data, "websearch.json")).cases;
  return dataset(
    "websearch",
    "Half are searches for a well-known corpus page, which is the expected result; half are questions about a subject, which two good sites among the results answer.",
    null,
    [...cases, ...topics],
  );
}

// ---------------------------------------------------------------------------------------------
// recipe: listing pages of sites that have a feed, so the right entries are known

/** A page that shows fewer of its feed's entries than this says too little about a recipe. */
const MIN_KNOWN = 3;

export function recipeCase(listings: string, slug: string): RecipeCase | null {
  const dir = join(listings, slug);
  const meta = readJson<{ page: string; feed: string }>(join(dir, "meta.json"));
  const html = readFileSync(join(dir, "page.html"), "utf8");
  const file = existsSync(join(dir, "feed.json")) ? "feed.json" : "feed.xml";
  const feed = parseFeed(readFileSync(join(dir, file), "utf8"), meta.feed);
  if (feed.format === "html") throw new Error(`${slug}: the feed is a web page`);
  const linked = new Set(
    [...html.matchAll(/\shref=(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)].flatMap((m) => {
      try {
        const href = (m[1] ?? m[2] ?? m[3] ?? "").replace(/&amp;/g, "&");
        return [comparableUrl(new URL(href, meta.page).href)];
      } catch {
        return [];
      }
    }),
  );
  const known = feed.items.flatMap(({ url, title, published }) =>
    url && title && linked.has(comparableUrl(url)) ? [{ url, title, published }] : [],
  );
  if (known.length < MIN_KNOWN) return null;
  return { id: slug, url: meta.page, html, outline: pageOutline(html), known, whole: false };
}

/** A page written by hand (`listing-corpus/by-hand/`): every entry it lists is known, or that it lists none. */
export function writtenCase(listings: string, slug: string): RecipeCase {
  const dir = join(listings, "by-hand", slug);
  const expected = readJson<{ page: string; entries: RecipeCase["known"] | null }>(
    join(dir, "expected.json"),
  );
  const html = readFileSync(join(dir, "page.html"), "utf8");
  return {
    id: `by-hand/${slug}`,
    url: expected.page,
    html,
    outline: pageOutline(html),
    known: expected.entries ?? [],
    whole: true,
  };
}

function recipe(paths: Paths): Dataset<"recipe"> {
  const slugs = readdirSync(paths.listings, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(paths.listings, e.name, "page.html")))
    .map((e) => e.name)
    .sort();
  return dataset(
    "recipe",
    "Pages that list articles, of sites that also have a feed, and pages of other kinds written by hand, some with no list at all. The model writes the page's recipe from its outline, the recipe is run on the page, and what it finds is scored against the entries that are known.",
    null,
    [
      ...slugs.flatMap((slug) => recipeCase(paths.listings, slug) ?? []),
      ...readdirSync(join(paths.listings, "by-hand"))
        .sort()
        .map((slug) => writtenCase(paths.listings, slug)),
    ],
  );
}

// ---------------------------------------------------------------------------------------------
// The old sets and the bench's own data

function decide(paths: Paths): Dataset<"decide"> {
  const { cases } = readJson<{ cases: DecideCase[] }>(join(paths.sets, "decide.json"));
  return dataset(
    "decide",
    "Bounded choices from enrichment (whether a new Topic is there under another name included) and linking, stored as the inputs production code turns into questions.",
    null,
    cases,
  );
}

function relate(paths: Paths): Dataset<"relate"> {
  const set = readJson<{
    relationTypes: { key: string; name: string; definition: string }[];
    cases: RelateCase[];
  }>(join(paths.sets, "relate.json"));
  return dataset(
    "relate",
    "Passage pairs to classify and explain with exact quotes.",
    { relationTypes: set.relationTypes },
    set.cases,
  );
}

function embed(paths: Paths): Dataset<"embed"> {
  const set = readJson<{
    documents: { id: string; text: string }[];
    queries: { text: string; relevant: string[] }[];
  }>(join(paths.sets, "embed.json"));
  const cases: EmbedCase[] = set.queries.map((q, i) => ({ id: `q${i + 1}`, ...q }));
  return dataset(
    "embed",
    "Queries ranked against passages by meaning; scored on the rank of the first relevant passage.",
    { documents: set.documents },
    cases,
  );
}

function watch(paths: Paths): Dataset<"watch"> {
  const { cases } = readJson<{ cases: WatchCase[] }>(join(paths.data, "watch.json"));
  return dataset(
    "watch",
    "Public talks on YouTube transcribed by the video model; scored on phrases each talk says and, where its length is known, on how far into it the transcript goes.",
    null,
    cases,
  );
}

function agent(paths: Paths): Dataset<"agent"> {
  const data = readJson<{
    shelf: { id: string; title: string; text: string }[];
    cases: AgentCase[];
  }>(join(paths.data, "agent.json"));
  return dataset(
    "agent",
    "Questions over a shelf of short notes; scored on citations, required phrases and the judge.",
    { shelf: data.shelf },
    data.cases,
  );
}

// ---------------------------------------------------------------------------------------------

/** The corpus pages, each once: a page captured again as its server sends it has the same text. */
export function corpusSlugs(corpus: string): string[] {
  return readdirSync(corpus, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(corpus, entry.name, "expected.md")))
    .map((entry) => entry.name)
    .filter((slug) => {
      const meta = join(corpus, slug, "meta.json");
      return (
        existsSync(meta) && readJson<{ captureMethod: string }>(meta).captureMethod !== "server"
      );
    })
    .sort();
}

export function buildDatasets(paths: Paths = repositoryPaths()): Built {
  const slugs = corpusSlugs(paths.corpus);
  return {
    decide: decide(paths),
    repair: repair(paths, slugs),
    summarise: summarise(paths),
    relate: relate(paths),
    watch: watch(paths),
    transcribe: transcribe(paths, slugs),
    embed: embed(paths),
    agent: agent(paths),
    websearch: websearch(paths),
    describe: describe(paths, slugs),
    recipe: recipe(paths),
  };
}

/**
 * The pairs a judge is tried on before its marks count (#1050). Their version covers everything
 * the judge is given besides an answer, so a changed rubric has every judge tried again.
 */
export function buildPlanted(paths: Paths = repositoryPaths()): PlantedSet {
  const pairs = readJson<PlantedPair[] | { pairs: PlantedPair[] }>(join(paths.data, "judge.json"));
  const list = Array.isArray(pairs) ? pairs : pairs.pairs;
  const prompts = (Object.keys(RUBRICS) as JudgedWorkload[]).map((w) => judgeMessages(w, "", ""));
  return { version: version({ judge: JUDGE_VERSION, prompts, list }), pairs: list };
}

/** Every workload the app has, so a new workload without a dataset fails here and in the test. */
export function missingDatasets(built: Partial<Built>): string[] {
  return WORKLOADS.filter((w) => !(w in built));
}

/** The site's stylesheet and the Riso display face (self-hosted, as the web app does). */
function copyStatic(assets: string) {
  const bench = join(dirname(fileURLToPath(import.meta.url)), "..");
  mkdirSync(join(assets, "fonts"), { recursive: true });
  for (const file of readdirSync(join(bench, "public")))
    copyFileSync(join(bench, "public", file), join(assets, file));
  const require = createRequire(join(bench, "package.json"));
  const font = require.resolve(
    "@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-opsz-normal.woff2",
  );
  copyFileSync(font, join(assets, "fonts", "bricolage-grotesque-latin-opsz-normal.woff2"));
}

async function main() {
  const assets = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "assets");
  copyStatic(assets);
  const out = join(assets, "datasets");
  mkdirSync(out, { recursive: true });
  const built = buildDatasets();
  const missing = missingDatasets(built);
  if (missing.length) throw new Error(`no dataset for ${missing.join(", ")}`);
  const prompts = await fingerprints();
  const index: Record<string, { version: string; prompt: string; cases: number }> = {};
  for (const [workload, set] of Object.entries(built) as [BenchWorkload, Dataset][]) {
    const prompt = prompts[workload];
    writeFileSync(join(out, `${workload}.json`), JSON.stringify({ ...set, prompt }));
    index[workload] = { version: set.version, prompt, cases: set.cases.length };
  }
  writeFileSync(join(out, "index.json"), JSON.stringify(index, null, 1));
  writeFileSync(join(out, "judge.json"), JSON.stringify(buildPlanted()));
  console.log(
    Object.entries(index)
      .map(([w, i]) => `${w}: ${i.cases} cases (${i.version}+${i.prompt})`)
      .join("\n"),
  );
}

if (process.argv[1] && /datasets\.(ts|mjs)$/.test(process.argv[1])) await main();
