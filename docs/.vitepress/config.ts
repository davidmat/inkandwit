import { defineConfig } from "vitepress";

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
