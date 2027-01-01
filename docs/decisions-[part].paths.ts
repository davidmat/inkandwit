import { decisionParts } from "./.vitepress/decisions";

/** A page for each part of `decisions.md` (decision 1486). */
export default {
  watch: ["./decisions.md"],
  paths: () =>
    decisionParts().parts.map((part) => ({
      params: { part: String(part.number) },
      content: part.markdown,
    })),
};
