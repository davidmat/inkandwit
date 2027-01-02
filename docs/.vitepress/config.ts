import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vitepress";
import { anchors, decisionLinks, decisionParts, indexPage } from "./decisions";

// The docs site is this folder, published as it is (decision 240). Its sections are here and on
// the home page (decision 630); the files stay flat in docs/, so their paths and addresses never
// change with the structure. A new file in docs/ gets a line in one section and in docs/index.md.
const sections = [
  {
    text: "Guides",
    items: [
      { text: "Getting started", link: "/getting-started" },
      { text: "The Chrome extension", link: "/extension" },
      { text: "Link or extension", link: "/link-or-extension" },
      { text: "The iPhone app", link: "/iphone-app" },
      { text: "Highlights, Collections and writing", link: "/highlights" },
      { text: "Feeds", link: "/feeds" },
      { text: "The Librarian", link: "/librarian" },
      { text: "The Encyclopedia", link: "/encyclopedia" },
      { text: "The keyboard", link: "/keyboard" },
      { text: "Connect an assistant", link: "/assistants" },
      { text: "Your data", link: "/your-data" },
      { text: "Accounts, invites and passkeys", link: "/accounts" },
      { text: "Coming from a read-later app", link: "/from-read-later" },
      { text: "Ink & Wit and Readwise", link: "/from-readwise" },
      { text: "Ink & Wit, NotebookLM and the LLM wiki", link: "/from-notebooklm" },
    ],
  },
  {
    text: "Migration guides",
    items: [{ text: "Moving to inkandwit.app", link: "/inkandwit-move" }],
  },
  {
    text: "Product",
    items: [
      { text: "Product spec", link: "/product-spec" },
      { text: "Brand guide", link: "/brand" },
      { text: "Translations", link: "/translations" },
      { text: "Design system", link: "/design-system" },
      { text: "Design review", link: "/design-review" },
    ],
  },
  {
    text: "Feature specs",
    items: [
      { text: "The feed reader", link: "/periodicals-reader" },
      { text: "Generated feeds", link: "/generated-feeds" },
      { text: "Modern web standards", link: "/web-standards" },
      { text: "Mixed media in one item", link: "/mixed-media" },
    ],
  },
  {
    text: "How it is built",
    items: [
      { text: "Architecture", link: "/architecture" },
      { text: "Scaling", link: "/scaling" },
      { text: "Member stores", link: "/member-stores" },
      { text: "Data model", link: "/data-model" },
      { text: "Admin portal", link: "/admin-portal" },
      { text: "How the iPhone app is built", link: "/apple-app" },
    ],
  },
  {
    text: "Testing and models",
    items: [
      { text: "Test corpus", link: "/test-corpus" },
      { text: "Feed corpus", link: "/feed-corpus" },
      { text: "Model test bench", link: "/test-bench" },
      { text: "Testing on staging", link: "/staging-testing" },
    ],
  },
  {
    text: "Operations",
    items: [
      { text: "Deploys and workflows", link: "/operations" },
      { text: "App Store", link: "/app-store" },
      { text: "Backups and restores", link: "/backups" },
      { text: "Security", link: "/security" },
      { text: "What is kept, and for how long", link: "/retention" },
      { text: "Privacy records", link: "/privacy-records" },
      { text: "Claude Code cloud setup", link: "/cloud-setup" },
      { text: "Chrome Web Store", link: "/chrome-web-store" },
    ],
  },
  {
    text: "Project",
    items: [
      { text: "Roadmap", link: "/roadmap" },
      { text: "Decisions", link: "/decisions" },
    ],
  },
];

const SITE = "https://docs.inkandwit.app";

/** The first paragraph of a page, as plain words: what a pasted link says under the title. */
function opening(file: string): string {
  const text = readFileSync(file, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "");
  const first = text.split(/\n{2,}/).find((part) => /^[A-Z*[]/.test(part)) ?? "";
  const plain = first.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*`]/g, "");
  return plain.length > 200 ? `${plain.slice(0, 197).replace(/\s+\S*$/, "")}…` : plain;
}

const { opening: decisionsOpening, parts } = decisionParts();
const where = anchors(parts);

export default defineConfig({
  title: "Ink & Wit docs",
  description: "What Ink & Wit does, how it is built and why.",
  outDir: "./dist",
  // GitHub Pages serves the site under /library/; the Docs workflow passes that in.
  base: process.env.DOCS_BASE ?? "/",
  cleanUrls: true,
  // The page footer shows when the file last changed on main, from git.
  lastUpdated: true,
  head: [
    ["link", { rel: "icon", href: "/favicon.ico", sizes: "32x32" }],
    ["link", { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" }],
    ["link", { rel: "apple-touch-icon", href: "/apple-touch-icon.png" }],
    ["meta", { property: "og:type", content: "article" }],
    ["meta", { property: "og:site_name", content: "Ink & Wit docs" }],
    ["meta", { property: "og:image", content: "https://inkandwit.app/og.png" }],
    ["meta", { name: "twitter:card", content: "summary_large_image" }],
  ],
  transformPageData(page, { siteConfig }) {
    if (page.params) page.title = `Decisions, part ${page.params.part}`;
    else if (!page.frontmatter.description)
      page.description = opening(join(siteConfig.srcDir, page.filePath));
  },
  transformHead({ pageData, title, description }) {
    const path = pageData.relativePath.replace(/(^|\/)index\.md$/, "$1").replace(/\.md$/, "");
    return [
      ["meta", { property: "og:title", content: title }],
      ["meta", { property: "og:description", content: description }],
      ["meta", { property: "og:url", content: `${SITE}/${path}` }],
    ];
  },
  vite: {
    plugins: [
      {
        // The page `/decisions` is the list of its parts; Search still reads the whole file.
        name: "decisions",
        enforce: "pre",
        transform: (_code: string, id: string) =>
          id.endsWith("/docs/decisions.md") ? indexPage(decisionsOpening, parts) : undefined,
      },
    ],
  },
  markdown: {
    config: (md) => decisionLinks(md as never, where),
    // The docs are plain Markdown: text such as <env> is text, not a tag.
    html: false,
  },
  themeConfig: {
    logo: { light: "/wordmark-light.svg", dark: "/wordmark-dark.svg", alt: "Ink & Wit" },
    siteTitle: "docs",
    socialLinks: [{ icon: "github", link: "https://github.com/davidmat/inkandwit" }],
    editLink: {
      // A part of the Decisions is edited where they all are.
      pattern: ({ filePath }) =>
        `https://github.com/davidmat/inkandwit/edit/main/docs/${filePath.startsWith("decisions") ? "decisions.md" : filePath}`,
      text: "Edit this page on GitHub",
    },
    nav: [
      { text: "Guides", link: "/getting-started" },
      { text: "Product", link: "/product-spec" },
      { text: "Architecture", link: "/architecture" },
      { text: "Operations", link: "/operations" },
      { text: "Decisions", link: "/decisions" },
      { text: "Roadmap", link: "https://github.com/davidmat/inkandwit/issues?q=label%3Aroadmap" },
    ],
    sidebar: sections.map((section) => ({ ...section, collapsed: false })),
    outline: { level: [2, 3] },
    search: { provider: "local" },
  },
});
