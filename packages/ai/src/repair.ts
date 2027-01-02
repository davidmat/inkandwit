/** The system prompt for the `repair` workload: HTML that both generic extractors failed on, to Markdown. */
export const REPAIR_PROMPT = [
  "Convert the main content of this web page to clean Markdown.",
  "Keep the article's text, headings, lists, tables, quotes, math (as $...$ and $$...$$) and",
  "code blocks exactly, with their language label. Leave out navigation, ads, comments, related",
  "links, cookie banners and footers. Do not summarise, translate or add anything.",
  "Reply with the Markdown only.",
].join(" ");
