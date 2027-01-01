import type { Block } from "@library/schema";
import { githubRepository } from "@library/schema/urls";
import { htmlToBlocks } from "../blocks";
import { normaliseCodeBlocks } from "../dom";
import { normaliseEmbeds } from "../embeds";
import { factLine, type ThreadPost, threadBlocks, titleBlock, words } from "./thread";
import type { SiteExtractor, SiteResult } from "./types";

/**
 * GitHub's pages that hold something to read (decision 1635): a repository, an issue, a pull
 * request or a discussion, a release, a file, a folder and a gist. Generic extractors take a
 * README's license and author sections for page furniture, and the page's own furniture for text.
 */
export const github: SiteExtractor = {
  name: "site-github",
  version: "2",
  matches: (url) => /^(?:www\.|gist\.)?github\.com$/.test(url.hostname),
  extract(document, url) {
    const parts = url.pathname.split("/").filter(Boolean);
    normaliseEmbeds(document);
    normaliseCodeBlocks(document);
    const read = new Reader(document, url.toString());
    if (url.hostname === "gist.github.com") return gist(read);
    if (githubRepository(url)) return repository(read, url);
    const kind = parts[2];
    if (kind === "issues" && parts[3]) return issue(read);
    if ((kind === "pull" && parts[3]) || (parts.includes("discussions") && parts.length > 3))
      return conversation(read);
    if (kind === "releases") return release(read, parts);
    if (kind === "blob") return file(read, parts);
    if (kind === "tree") return folder(read, parts);
    const article = document.querySelector("article.markdown-body");
    return article ? { blocks: read.markdown(article) } : null;
  },
};

/** Reads the parts of one page, each with names of its own for the places it holds. */
class Reader {
  private part = 0;
  constructor(
    readonly document: Document,
    private readonly baseUrl: string,
  ) {}

  /** What somebody wrote in GitHub's Markdown, drawn by GitHub. */
  markdown(el: Element): Block[] {
    for (const extra of Array.from(
      el.querySelectorAll("a.anchor, clipboard-copy, button, [role='toolbar'], .sr-only"),
    ))
      extra.remove();
    return htmlToBlocks(el, { baseUrl: this.baseUrl, places: `part-${++this.part}-` });
  }

  first(selector: string): Element | null {
    return this.document.querySelector(selector);
  }
}

/** A repository: what it says it is, then its README, or that it has none. */
function repository(read: Reader, url: URL): SiteResult | null {
  const name = repositoryNamed(read.document, url.pathname);
  const article = read.first("article.markdown-body");
  if (!name && !article) return null;
  const blocks: Block[] = name ? [titleBlock(name), ...about(read.document)] : [];
  if (article) {
    withoutHeaderLinkRows(article);
    blocks.push(...read.markdown(article));
  } else if (namesReadme(read.document)) return null;
  else blocks.push(...factLine(["This repository has no README."]));
  return { blocks, ...(name ? { title: name } : {}), final: true };
}

/** Whether the page lists a README it does not show where this reader looks for one. */
function namesReadme(document: Document): boolean {
  return Array.from(document.querySelectorAll("a[href]")).some(
    (a) =>
      a.getAttribute("href") === "#readme-ov-file" ||
      /\/blob\/[^?#]*\/readme(?:\.\w+)?$/i.test(a.getAttribute("href") ?? ""),
  );
}

/**
 * The `owner/name` of the repository whose page this is, as the page spells it, or null for
 * another page. A page for a signed-in reader has no `octolytics` name, and both have the others.
 */
export function repositoryNamed(document: Document, pathname: string): string | null {
  const [owner, name, ...rest] = pathname.split("/").filter(Boolean);
  if (!owner || !name || rest.length) return null;
  const path = `${owner}/${name.replace(/\.git$/, "")}`.toLowerCase();
  const said = (selector: string) =>
    document.querySelector(selector)?.getAttribute("content")?.trim() ?? "";
  const names = [
    said('meta[name="octolytics-dimension-repository_nwo"]'),
    /^github\.com\/([\w.-]+\/[\w.-]+) git /.exec(said('meta[name="go-import"]'))?.[1],
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)$/.exec(said('meta[property="og:url"]'))?.[1],
  ];
  const found = names.find((value) => value?.toLowerCase() === path);
  // An organisation or a topic has an address of two parts as well.
  return found && githubRepository(new URL(`https://github.com/${found}`)) ? found : null;
}

/** The page's About box: its description, and a line of its language, licence, stars and site. */
function about(document: Document): Block[] {
  const headings = Array.from(document.querySelectorAll("h2"));
  const box = headings.find((h2) => words(h2) === "About")?.parentElement;
  if (!box) return [];
  const description = words(Array.from(box.children).find((el) => el.tagName === "P"));
  const links = Array.from(box.querySelectorAll("a, button"));
  const license = links
    .map(words)
    .find((text) => /^[\w.,+ -]+ licen[cs]e(?:s found)?$/i.test(text))
    ?.replace(/ found$/, "");
  const stars = Array.from(box.querySelectorAll("span, a"))
    .map(words)
    .find((text) => /^[\d.,]+[km]? stars?$/i.test(text));
  const languages = headings.find((h2) => words(h2) === "Languages")?.parentElement;
  const language = words(languages?.querySelector('[itemprop="keywords"]'));
  const site = Array.from(box.querySelectorAll('a[rel~="nofollow"]')).find((a) =>
    /^https?:/.test(a.getAttribute("href") ?? ""),
  );
  const topics = Array.from(box.querySelectorAll('a[href^="/topics/"]')).map(words);
  const line = factLine([language, license, stars]);
  const facts = line[0];
  if (site && facts?.type === "paragraph")
    facts.content.push(
      { text: " · " },
      { text: words(site), href: site.getAttribute("href") as string },
    );
  return [
    ...factLine([description]),
    ...line,
    ...factLine([topics.length > 0 && `Topics: ${topics.join(", ")}`]),
  ];
}

/** An issue: its title, its state and labels, and what each person wrote. */
function issue(read: Reader): SiteResult | null {
  const title = words(read.first('[data-testid="issue-title"]'));
  const body = read.first('[data-testid="issue-body-viewer"]');
  if (!title || !body) return conversation(read);
  const author = words(read.first('[data-testid="issue-body-header-author"]'));
  const labels = Array.from(
    read.document.querySelectorAll(
      '[data-testid="issue-labels"] a [class*="LabelText"], [data-testid="issue-labels"] a',
    ),
  ).map(words);
  const posts: ThreadPost[] = [{ author, depth: 0, blocks: read.markdown(body) }];
  for (const box of Array.from(
    read.document.querySelectorAll('[data-testid^="comment-viewer-outer-box"]'),
  )) {
    const text = box.querySelector('[data-testid="markdown-body"]');
    if (!text) continue;
    posts.push({
      author: words(box.querySelector('a[data-testid="avatar-link"]')) || undefined,
      depth: 0,
      blocks: read.markdown(text),
    });
  }
  const published = read
    .first('[data-testid="issue-body-header-link"] relative-time')
    ?.getAttribute("datetime");
  return {
    blocks: [
      titleBlock(title),
      ...factLine([
        words(read.first('[data-testid="header-state"]')),
        [...new Set(labels.filter(Boolean))].join(", "),
      ]),
      ...threadBlocks(posts),
    ],
    title,
    ...(author ? { author } : {}),
    ...(published ? { published } : {}),
    final: true,
  };
}

/** A pull request or a discussion, drawn by GitHub's older pages. */
function conversation(read: Reader): SiteResult | null {
  const { document } = read;
  const said = /^(.+?)(?: by [\w-]+)? · .*(?:Pull Request|Issue|Discussion) #\d+/.exec(
    words(read.first("title")),
  )?.[1];
  const title =
    words(read.first('.js-issue-title, [data-component="PH_Title"] .markdown-title')) || said;
  const posts: ThreadPost[] = [];
  let published: string | null = null;
  for (const body of Array.from(document.querySelectorAll(".js-comment-body"))) {
    const head = headOf(body);
    published ??= head?.time ?? null;
    posts.push({
      author: head?.author,
      about: firstOfReview(body),
      depth: body.closest('[id^="child-comments-"]') ? 1 : 0,
      blocks: read.markdown(body),
    });
  }
  if (!title || !posts.length) return null;
  const author = posts[0]?.author;
  return {
    blocks: [titleBlock(title), ...factLine([words(read.first(".State"))]), ...threadBlocks(posts)],
    title,
    ...(author ? { author } : {}),
    ...(published ? { published } : {}),
    final: true,
  };
}

/** Who wrote a comment and when: the nearest box around it that names somebody. */
function headOf(body: Element): { author: string; time: string | null } | null {
  for (let box = body.parentElement, up = 0; box && up < 12; box = box.parentElement, up++) {
    const author = Array.from(
      box.querySelectorAll("a.author, .timeline-comment-header-text a[href^='/']"),
    ).find((a) => !body.contains(a));
    if (author)
      return {
        author: words(author),
        time: box.querySelector("relative-time")?.getAttribute("datetime") ?? null,
      };
  }
  return null;
}

/** The file a review's first comment is about; the answers to it are about the same. */
function firstOfReview(body: Element): string | undefined {
  const review = body.closest(".review-thread-component, review-thread-collapsible");
  if (!review || review.querySelector(".js-comment-body") !== body) return undefined;
  return words(review.querySelector("a.text-mono")) || undefined;
}

/** A release: its name, who released it, and its notes. */
function release(read: Reader, parts: string[]): SiteResult | null {
  const notes = read.first('[data-test-selector="body-content"]');
  const box = notes?.closest(".Box-body");
  const name = words(box?.querySelector("h1"));
  // A name that is only a number says nothing away from the repository.
  const title = /^v?\d[\w.+-]*$/i.test(name) ? `${parts[1]} ${name}` : name;
  // The list of releases has no name of its own, and its notes are cut short.
  if (!notes || !box || !title) return null;
  const author = words(box.querySelector('a.text-bold[href^="/"]'));
  const published = box.querySelector("relative-time")?.getAttribute("datetime");
  return {
    blocks: [titleBlock(title), ...read.markdown(notes)],
    title,
    ...(author ? { author } : {}),
    ...(published ? { published } : {}),
    final: true,
  };
}

/** A file: a text GitHub draws is that text, and any other is its code. */
function file(read: Reader, parts: string[]): SiteResult | null {
  const path = decode(parts.slice(4).join("/"));
  const title = `${parts[0]}/${parts[1]}: ${path}`;
  const drawn = read.first("article.markdown-body");
  if (drawn) return { blocks: [titleBlock(title), ...read.markdown(drawn)], title, final: true };
  const code = source(read.first("#read-only-cursor-text-area"));
  if (!code) return null;
  return {
    blocks: [titleBlock(title), { type: "code", language: languageOf(path), text: code }],
    title,
    final: true,
  };
}

/** A folder: its README, or the names in it. */
function folder(read: Reader, parts: string[]): SiteResult | null {
  const title = `${parts[0]}/${parts[1]}: ${decode(parts.slice(4).join("/")) || (parts[3] ?? "")}`;
  const article = read.first("article.markdown-body");
  if (article)
    return { blocks: [titleBlock(title), ...read.markdown(article)], title, final: true };
  const names = Array.from(
    read.document.querySelectorAll(
      'td.react-directory-row-name-cell-large-screen a[href*="/blob/"], td.react-directory-row-name-cell-large-screen a[href*="/tree/"]',
    ),
  ).map(words);
  if (!names.length) return null;
  const items = names.map((text): Block[] => [{ type: "paragraph", content: [{ text }] }]);
  return {
    blocks: [titleBlock(title), { type: "list", ordered: false, items }],
    title,
    final: true,
  };
}

/** A gist: what it is said to be, each of its files, and the comments. */
function gist(read: Reader): SiteResult | null {
  const files = Array.from(read.document.querySelectorAll(".file"));
  const named = files.map((el) => words(el.querySelector(".gist-blob-name")));
  const title = words(read.first('[itemprop="about"]')) || named[0];
  if (!files.length || !title) return null;
  const blocks: Block[] = [titleBlock(title)];
  for (const [i, el] of files.entries()) {
    const name = named[i] ?? "";
    if (name && name !== title)
      blocks.push({ type: "heading", level: 2, content: [{ text: name }] });
    const drawn = el.querySelector("article.markdown-body");
    if (drawn) blocks.push(...read.markdown(drawn));
    else {
      const lines = Array.from(el.querySelectorAll("td.blob-code")).map((td) =>
        (td.textContent ?? "").replace(/^\n$|\n$/g, ""),
      );
      const text = lines.join("\n").replace(/\s+$/, "");
      if (text) blocks.push({ type: "code", language: languageOf(name), text });
    }
  }
  const posts = Array.from(read.document.querySelectorAll(".js-comment-body")).map(
    (body): ThreadPost => ({
      author: headOf(body)?.author,
      depth: 0,
      blocks: read.markdown(body),
    }),
  );
  if (posts.length)
    blocks.push(
      { type: "heading", level: 2, content: [{ text: "Comments" }] },
      ...threadBlocks(posts),
    );
  const author = words(read.first(".gisthead h1 .author a, .gisthead h1 a"));
  return { blocks, title, ...(author ? { author } : {}), final: true };
}

/** The text of the field GitHub lays over a file's drawn lines. linkedom keeps it as written. */
function source(field: Element | null): string {
  if (!field) return "";
  const holder = field.ownerDocument.createElement("pre");
  holder.innerHTML = field.innerHTML;
  return (holder.textContent ?? "").replace(/^\n/, "").replace(/\s+$/, "");
}

/** Endings that do not name their language; any other names it well enough. */
const ENDINGS: Record<string, string> = {
  py: "python",
  rb: "ruby",
  rs: "rust",
  kt: "kotlin",
  h: "c",
  hpp: "cpp",
  cc: "cpp",
  cs: "csharp",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  mts: "typescript",
  yml: "yaml",
  sh: "bash",
  zsh: "bash",
  md: "markdown",
  ex: "elixir",
  exs: "elixir",
  hs: "haskell",
  pl: "perl",
  txt: "",
};

function languageOf(path: string): string | null {
  const name = path.split("/").at(-1)?.toLowerCase() ?? "";
  if (name === "dockerfile" || name === "makefile") return name;
  const ending = /\.([a-z0-9]+)$/.exec(name)?.[1];
  return ending ? (ENDINGS[ending] ?? ending) || null : null;
}

function decode(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/**
 * README headers often carry a row of links (Docs • Discord • X) or a lone link styled as a
 * heading ("Read the docs →") before the first section: navigation, not text. Drops rows
 * made only of links that come before the first second-level heading.
 */
function withoutHeaderLinkRows(root: Element): void {
  for (const el of Array.from(root.querySelectorAll("*"))) {
    if (el.matches("h2")) break;
    if (!el.matches("p, h3, h4, h5, h6, div[align]") || el.querySelector("h1, h2")) continue;
    const links = Array.from(el.querySelectorAll("a"));
    if (links.length === 0 || el.querySelector("img, pre, code")) continue;
    let rest = el.textContent ?? "";
    for (const link of links) rest = rest.replace(link.textContent ?? "", "");
    if (/^[\s•·|/,-]*$/u.test(rest)) el.remove();
  }
}
