import { defineConfig } from "vitepress";

// The docs site is this folder, published as it is (decision 240).
// A page is added here when a file is added to docs/.
const pages = [
  { text: "Product spec", link: "/product-spec" },
  { text: "Architecture", link: "/architecture" },
  { text: "Data model", link: "/data-model" },
  { text: "Brand guide", link: "/brand" },
  { text: "Design system", link: "/design-system" },
  { text: "Design review", link: "/design-review" },
  { text: "Decisions", link: "/decisions" },
  { text: "Roadmap", link: "/roadmap" },
  { text: "Test corpus", link: "/test-corpus" },
  { text: "Periodicals as a feed reader", link: "/periodicals-reader" },
  { text: "Feed corpus", link: "/feed-corpus" },
  { text: "Modern web standards", link: "/web-standards" },
  { text: "Model test bench", link: "/test-bench" },
  { text: "Cloud setup", link: "/cloud-setup" },
  { text: "Connect an assistant", link: "/assistants" },
  { text: "Chrome Web Store", link: "/chrome-web-store" },
  { text: "Moving to inkandwit.app", link: "/inkandwit-move" },
];

export default defineConfig({
  title: "Ink & Wit docs",
  description: "What Ink & Wit does, how it is built and why.",
  outDir: "./dist",
  // GitHub Pages serves the site under /library/; the Docs workflow passes that in.
  base: process.env.DOCS_BASE ?? "/",
  cleanUrls: true,
  // The page footer shows when the file last changed on main, from git.
  lastUpdated: true,
  markdown: {
    // The docs are plain Markdown: text such as <env> is text, not a tag.
    html: false,
  },
  themeConfig: {
    nav: [
      { text: "Product spec", link: "/product-spec" },
      { text: "Architecture", link: "/architecture" },
      { text: "Decisions", link: "/decisions" },
      { text: "Roadmap", link: "https://github.com/davidmat/library/issues?q=label%3Aroadmap" },
    ],
    sidebar: [{ text: "Documents", items: pages }],
    outline: { level: [2, 3] },
    search: { provider: "local" },
  },
});
