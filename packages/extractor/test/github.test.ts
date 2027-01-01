import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Block, inlineText } from "@library/schema";
import { describe, expect, it } from "vitest";
import { isBadge } from "../src/blocks";
import { extract, parseDocument } from "../src/index";
import { repositoryNamed } from "../src/sites/github";

// Whole saved pages: a shared machine takes ten times as long as a quiet one.
describe("GitHub READMEs (issue #105)", { timeout: 300_000 }, () => {
  it("titles a repository's home page owner/name, only when the page says it is that repository", () => {
    const named = (head: string, address: string) =>
      repositoryNamed(
        parseDocument(`<html><head>${head}</head><body></body></html>`),
        new URL(address).pathname,
      );
    const octolytics = (nwo: string) =>
      `<meta name="octolytics-dimension-repository_nwo" content="${nwo}">`;
    expect(named(octolytics("request/request"), "https://github.com/request/request")).toBe(
      "request/request",
    );
    expect(named(octolytics("junegunn/fzf"), "https://github.com/junegunn/fzf/")).toBe(
      "junegunn/fzf",
    );
    // The page a signed-in reader gets names the repository in these two only (issue #1118).
    const address = '<meta property="og:url" content="https://github.com/honojs/hono">';
    const go =
      '<meta name="go-import" content="github.com/honojs/hono git https://github.com/honojs/hono.git">';
    expect(named(address, "https://github.com/honojs/hono")).toBe("honojs/hono");
    expect(named(go, "https://github.com/HonoJS/hono.git")).toBe("honojs/hono");
    expect(
      named(
        octolytics("request/request"),
        "https://github.com/request/request/blob/main/README.md",
      ),
    ).toBeNull();
    // github.com's own two-part pages are not repositories.
    expect(named("", "https://github.com/apps/dependabot")).toBeNull();
    expect(
      named(
        '<meta property="og:url" content="https://github.com/topics/sqlite">',
        "https://github.com/topics/sqlite",
      ),
    ).toBeNull();
  });

  it("drops status badges and keeps other images", async () => {
    expect(isBadge("https://img.shields.io/npm/v/zod.svg")).toBe(true);
    expect(isBadge("https://github.com/junegunn/fzf/actions/workflows/linux.yml/badge.svg")).toBe(
      true,
    );
    expect(isBadge("https://badge.fury.io/js/hono.svg")).toBe(true);
    expect(isBadge("https://raw.githubusercontent.com/o/r/main/screenshot.png")).toBe(false);
    // A picture called badge on an ordinary site is kept.
    expect(isBadge("https://news.example/images/badge.png")).toBe(false);
    expect(isBadge("https://museum.example/badge/medal.jpg")).toBe(false);
    expect(isBadge("https://gitlab.com/o/r/badges/main/pipeline.svg")).toBe(true);
    const html = `<!doctype html><html><head><meta name="octolytics-dimension-repository_nwo" content="request/request"><title>GitHub - request/request: 🏊🏾 Simplified HTTP request client.</title></head><body><article class="markdown-body">
<h1>Request</h1>
<p><a href="https://npmjs.org/request"><img src="https://img.shields.io/npm/v/request.svg" alt="npm"></a>
<a href="https://ci.example/request"><img src="https://github.com/request/request/actions/workflows/ci.yml/badge.svg" alt="CI"></a></p>
<p>Request is designed to be the simplest way possible to make http calls. It supports HTTPS and follows redirects by default, which is what most callers want from a client like this one.</p>
<p><img src="https://raw.githubusercontent.com/request/request/main/diagram.png" alt="How a request flows"></p>
<p>It streams bodies, handles forms and multipart uploads, and lets a caller set every header it needs on the way out.</p>
</article></body></html>`;
    const result = await extract({ url: "https://github.com/request/request", html } as never);
    expect(result.title).toBe("request/request");
    const images = JSON.stringify(result.blocks).match(/"src":"[^"]+"/g) ?? [];
    expect(images).toEqual([
      '"src":"https://raw.githubusercontent.com/request/request/main/diagram.png"',
    ]);
    // The links that wrapped the badges go with them: no empty link or paragraph is left.
    expect(JSON.stringify(result.blocks)).not.toMatch(/npmjs\.org|ci\.example/);
    const texts = result.blocks
      .filter((b) => b.type === "paragraph")
      .map((b) => JSON.stringify(b).replace(/"[a-z]+":/g, ""));
    expect(texts.every((t) => /[A-Za-z]{3}/.test(t))).toBe(true);
  });

  const corpus = join(import.meta.dirname, "../../../corpus");
  const saved = (slug: string) => readFileSync(join(corpus, slug, "source.html"), "utf8");

  it("keeps no badge of a real page and titles each owner/name (issue #1118)", async () => {
    const pages = readdirSync(corpus).filter((slug) => /^github-.*-readme$/.test(slug));
    expect(pages.length).toBeGreaterThan(10);
    for (const slug of pages) {
      const { url } = JSON.parse(readFileSync(join(corpus, slug, "meta.json"), "utf8"));
      const result = await extract({ url, html: saved(slug) });
      expect(result.title, slug).toBe(new URL(url).pathname.slice(1));
      const images = JSON.stringify(result.blocks).match(/"src":"[^"]+"/g) ?? [];
      const badges = images.filter((src) => {
        const proxied = /camo\.githubusercontent\.com\/[\da-f]+\/([\da-f]+)/.exec(src)?.[1];
        return isBadge(proxied ? Buffer.from(proxied, "hex").toString() : src.slice(7, -1));
      });
      expect(badges, slug).toEqual([]);
    }
  });

  it("says what a repository is before its README, and when it has none (issue #1120)", async () => {
    const hono = await extract({
      url: "https://github.com/honojs/hono",
      html: saved("github-hono-readme"),
    });
    expect(hono.blocks.slice(0, 4).map(textOf)).toEqual([
      "honojs/hono",
      "Web framework built on Web Standards",
      expect.stringMatching(/^TypeScript · MIT license · [\d.]+k stars · hono\.dev$/),
      expect.stringMatching(/^Topics: aws-lambda, bun, /),
    ]);
    const bare = await extract({
      url: "https://github.com/octocat/octocat.github.io",
      html: saved("github-no-readme"),
    });
    expect(bare.blocks.map(textOf)).toEqual([
      "octocat/octocat.github.io",
      "CSS · 1.2k stars",
      "This repository has no README.",
    ]);
  });

  it("reads an issue, a pull request and a discussion as what each person wrote", async () => {
    const issue = await extract({
      url: "https://github.com/simonw/sqlite-utils/issues/606",
      html: saved("github-issue-type-aliases"),
    });
    expect(issue).toMatchObject({
      title: "str and int as aliases for text and integer",
      author: "simonw",
      published: "2023-12-06",
    });
    expect(textOf(issue.blocks[1] as Block)).toBe("Closed · cli-tool, enhancement");
    expect(issue.blocks.map(textOf).filter((text) => text === "simonw")).toHaveLength(3);
    const pull = await extract({
      url: "https://github.com/simonw/sqlite-utils/pull/203",
      html: saved("github-pull-sqlite-utils"),
    });
    expect(pull).toMatchObject({ author: "drkane", published: "2020-11-16" });
    expect(pull.blocks.map(textOf)).toContain("simonw on sqlite_utils/db.py");
    const discussion = await extract({
      url: "https://github.com/orgs/honojs/discussions/2000",
      html: saved("github-discussion-hono"),
    });
    // An answer to a comment is set below it.
    expect(discussion.blocks.some((block) => block.type === "quote")).toBe(true);
  });

  it("reads a file as its code, in its language, with its characters as they are", async () => {
    const html = `<html><body><textarea id="read-only-cursor-text-area">if (a &lt; b &amp;&amp; c) {
  go();
}
</textarea></body></html>`;
    const url = "https://github.com/o/r/blob/main/src/go%20on.ts";
    const { title, blocks } = await extract({ url, html });
    expect(title).toBe("o/r: src/go on.ts");
    expect(blocks[1]).toEqual({
      type: "code",
      language: "typescript",
      text: "if (a < b && c) {\n  go();\n}",
    });
    // A folder may be named as one of GitHub's own places.
    const named = await extract({ url: url.replace("/src/", "/discussions/"), html });
    expect(named.title).toBe("o/r: discussions/go on.ts");
    expect(named.blocks[1]?.type).toBe("code");
  });
});

function textOf(block: Block): string {
  return "content" in block ? inlineText(block.content) : "";
}
