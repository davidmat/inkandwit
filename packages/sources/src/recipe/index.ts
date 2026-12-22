/**
 * Feeds made from pages that have none (issue #154, docs/generated-feeds.md): recipes, running
 * them, the outline a model writes one from, writing the feed, and robots.txt.
 */
export { isWebPage } from "../feed/parse";
export { decodeFeed as decodePage } from "../feed/read";
export * from "./dates";
export * from "./outline";
export * from "./recipe";
export * from "./robots";
export * from "./write";
