/**
 * Code and formulas painted once their library is there: each is loaded with the first text that
 * needs it, KaTeX with its stylesheet. Nothing else may import the two (a test of the web app
 * fails on it), or they are in the file every text waits for.
 */
import { paintOnceLoaded } from "./painters";

paintOnceLoaded({
  code: async () => (await import("highlight.js/lib/common")).default,
  math: async () => {
    const [{ default: katex }] = await Promise.all([
      import("katex"),
      import("katex/dist/katex.min.css"),
    ]);
    return katex;
  },
});
