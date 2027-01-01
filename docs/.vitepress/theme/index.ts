import type { Theme } from "vitepress";
import DefaultTheme from "vitepress/theme-without-fonts";
import { h } from "vue";
import "./docs.css";

/** The ways back to Ink & Wit, at the end of every page. */
const WAYS = [
  ["Open the app", "https://members.inkandwit.app/"],
  ["Ink & Wit", "https://inkandwit.app/"],
  ["Support", "https://inkandwit.app/support"],
  ["Privacy", "https://inkandwit.app/privacy"],
  ["Terms", "https://inkandwit.app/terms"],
] as const;

const ways = () =>
  h(
    "nav",
    { class: "ways", "aria-label": "Ink & Wit" },
    WAYS.map(([name, href]) => h("a", { href }, name)),
  );

/** `/decisions#d1254` is in one of the page's parts: goes on to it (decision 1486). */
async function toPart(path: string, go: (to: string) => void) {
  const { pathname, hash } = new URL(path, location.href);
  if (!/\/decisions(\.html)?$/.test(pathname) || hash.length < 2) return;
  const { data } = await import("./anchors.data");
  const part = data[decodeURIComponent(hash.slice(1))];
  if (part) go(`${pathname.replace(/(\.html)?$/, "")}-${part}${hash}`);
}

/**
 * Marks the row an address names. The router goes from page to page without the browser's own
 * navigation, so `:target` is never set.
 */
function markRow() {
  for (const row of document.querySelectorAll("tr.named")) row.classList.remove("named");
  const id = decodeURIComponent(location.hash.slice(1));
  const row = id ? document.getElementById(id) : null;
  if (row?.tagName === "TR") row.classList.add("named");
}

export default {
  extends: DefaultTheme,
  Layout: () => h(DefaultTheme.Layout, null, { "doc-after": ways }),
  enhanceApp({ router }) {
    if (typeof window === "undefined") return;
    window.addEventListener("hashchange", markRow);
    router.onAfterRouteChange = async (to) => {
      await toPart(to, (part) => router.go(part));
      requestAnimationFrame(markRow);
    };
  },
} satisfies Theme;
