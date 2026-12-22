/**
 * Captures the pages listed in listing-corpus/capture.txt that have no source file yet, each with
 * the feed of the same site (docs/generated-feeds.md, "The listing corpus"). The two are fetched
 * side by side, so the feed says which entries the page lists. The page is kept without what no
 * selector looks at (scripts, styles, drawings, comments), and both without tokens and e-mail
 * addresses (`scrub`). One that fails is skipped and reported.
 *
 *   node scripts/capture-listings.ts [slug ...]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_BYTES, scrub, trimJson, trimXml } from "./capture-feeds.ts";
import { checkAddress, checkSlug, fetchPublic } from "./capture-rules.ts";

const CORPUS = new URL("../listing-corpus/", import.meta.url).pathname;
/** A listing often shows twenty or thirty entries, so more of the feed is kept than for the feed corpus. */
const KEEP_ENTRIES = 30;
const FEWER_ENTRIES = 6;
const USER_AGENT = "Mozilla/5.0 (compatible; LibraryBot/1.0; feed reader)";

export interface ListingToCapture {
  slug: string;
  page: string;
  feed: string;
}

/** The capture list: `<slug> <page> <feed>` lines. */
export function parseListingList(text: string): ListingToCapture[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const [slug, page, feed] = line.split(/\s+/);
      if (!slug || !page || !feed) throw new Error(`bad capture line: ${line}`);
      return {
        slug: checkSlug(slug),
        page: checkAddress(page).href,
        feed: checkAddress(feed).href,
      };
    });
}

/** A page without its scripts, styles, drawings and comments. */
export function slimPage(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|svg|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/\s(?:style|srcset|sizes|on\w+)=(?:"[^"]*"|'[^']*')/gi, "")
    .replace(/\s(?:src|href)=(["'])data:[^"']*\1/gi, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n");
}

async function read(address: string, accept: string): Promise<Buffer> {
  const response = await fetchPublic(address, {
    headers: { Accept: accept, "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${address}`);
  return Buffer.from(await response.arrayBuffer());
}

async function main() {
  const only = new Set(process.argv.slice(2));
  const listings = parseListingList(readFileSync(join(CORPUS, "capture.txt"), "utf8")).filter(
    (l) => (only.size ? only.has(l.slug) : true) && !existsSync(join(CORPUS, l.slug, "page.html")),
  );
  const failed: string[] = [];
  for (const listing of listings) {
    try {
      const [sentPage, sentFeed] = await Promise.all([
        read(listing.page, "text/html"),
        read(
          listing.feed,
          "application/atom+xml, application/rss+xml, application/xml;q=0.9, */*;q=0.1",
        ),
      ]);
      const page = scrub(Buffer.from(slimPage(sentPage.toString("utf8"))));
      if (page.byteLength > MAX_BYTES * 2) throw new Error(`page too large (${page.byteLength})`);
      const json = sentFeed.toString("utf8").trimStart().startsWith("{");
      const cut = (keep: number) =>
        json ? trimJson(scrub(sentFeed), keep) : trimXml(scrub(sentFeed), keep);
      const whole = cut(KEEP_ENTRIES);
      const feed = whole.body.byteLength > MAX_BYTES ? cut(FEWER_ENTRIES) : whole;
      if (!feed.entries) throw new Error("the feed has no entries");
      const dir = join(CORPUS, listing.slug);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "page.html"), page);
      writeFileSync(join(dir, json ? "feed.json" : "feed.xml"), feed.body);
      const meta = {
        page: listing.page,
        feed: listing.feed,
        capturedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
        capturedWith: `fetch (Node, GitHub Actions) as "${USER_AGENT}"`,
      };
      writeFileSync(join(dir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
      console.log(`captured ${listing.slug} (${page.byteLength} bytes, ${feed.kept} entries)`);
    } catch (error) {
      const reason = (error as Error).message.split("\n")[0];
      failed.push(`${listing.slug}: ${reason}`);
      console.log(`skipped ${listing.slug}: ${reason}`);
    }
  }
  console.log(`\n${listings.length - failed.length} captured, ${failed.length} skipped`);
  if (process.env.GITHUB_STEP_SUMMARY)
    writeFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Listing capture\n\n${listings.length - failed.length} captured, ${failed.length} skipped\n\n${failed.map((f) => `- ${f}`).join("\n")}\n`,
      { flag: "a" },
    );
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
