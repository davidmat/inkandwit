/**
 * The web app manifest (epic #131, part 1; decision 520). It is written at build time, because
 * the web app is built once per environment: `VITE_APP_NAME` names it ("Ink & Wit staging" on
 * staging), so two installed apps can be told apart. Every address in it is a path, so it holds
 * on either origin. `pnpm --filter @library/web manifest-screenshots` draws the screenshots.
 */
import type { Plugin } from "vite";

export const MANIFEST_PATH = "/manifest.webmanifest";

/** The default name, and production's. */
export const APP_NAME = "Ink & Wit";

export const DESCRIPTION =
  "A library with a Librarian: save articles, videos, posts, PDFs and feeds, and the Librarian compiles what you read into an encyclopedia with a source for every sentence.";

/** The screenshots Chrome's install dialog shows, drawn from the screens harness. */
export const SCREENSHOTS = [
  {
    src: "/screenshots/desktop.png",
    sizes: "1440x900",
    type: "image/png",
    form_factor: "wide",
    label: "The Reading shelf of the Library",
    screen: "library-reading",
    size: "desktop",
  },
  {
    src: "/screenshots/phone.png",
    sizes: "390x844",
    type: "image/png",
    form_factor: "narrow",
    label: "The Reading shelf of the Library on a phone",
    screen: "library-reading",
    size: "phone",
  },
] as const;

/** The app's shortcuts (the icon's menu in the Dock or the taskbar). `/share` opens Add. */
export const SHORTCUTS = [
  { name: "Add", description: "Add links or files", url: "/share" },
  { name: "Search", description: "Search the library", url: "/search" },
  { name: "Chat", description: "Ask the Librarian", url: "/chat" },
  { name: "Feeds", description: "Read your feeds", url: "/periodicals" },
] as const;

export function webManifest(name: string = APP_NAME) {
  return {
    id: "/",
    name,
    short_name: name,
    description: DESCRIPTION,
    start_url: "/",
    scope: "/",
    display: "standalone",
    // The paper and the plate of the Riso palette (light), as in index.html's theme-color.
    background_color: "#fafafa",
    theme_color: "#fafafa",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: SHORTCUTS.map((s) => ({
      name: s.name,
      short_name: s.name,
      description: s.description,
      url: s.url,
      icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png" }],
    })),
    screenshots: SCREENSHOTS.map(({ src, sizes, type, form_factor, label }) => ({
      src,
      sizes,
      type,
      form_factor,
      label,
    })),
    // A shortcut, a share or a file opens in the window that is already open.
    launch_handler: { client_mode: ["navigate-existing", "auto"] },
    // Links shared to the app open the Add dialog filled in; nothing is saved before Save
    // (decision 487). Android and ChromeOS; the iPhone uses a Shortcut to the same address.
    share_target: {
      action: "/share",
      method: "GET",
      params: { title: "title", text: "text", url: "url" },
    },
    // "Open with Library" for PDF and EPUB in the installed desktop app (decision 488).
    file_handlers: [
      {
        // `open=file`: the app waits for the launch queue instead of opening an empty Add dialog.
        action: "/share?open=file",
        accept: {
          "application/pdf": [".pdf"],
          "application/epub+zip": [".epub"],
        },
        launch_type: "single-client",
      },
    ],
  };
}

/**
 * Serves the manifest in `vite dev` and writes it into the build, named from `VITE_APP_NAME`;
 * index.html's `apple-mobile-web-app-title` carries the same name for Safari.
 */
export function manifestPlugin(): Plugin {
  let name = APP_NAME;
  const json = () => `${JSON.stringify(webManifest(name), null, 2)}\n`;
  return {
    name: "library-manifest",
    configResolved(config) {
      name = config.env.VITE_APP_NAME || APP_NAME;
    },
    configureServer(server) {
      server.middlewares.use(MANIFEST_PATH, (_req, res) => {
        res.setHeader("content-type", "application/manifest+json");
        res.end(json());
      });
    },
    transformIndexHtml: () => [
      {
        tag: "meta",
        attrs: { name: "apple-mobile-web-app-title", content: name },
        injectTo: "head",
      },
    ],
    generateBundle() {
      if (this.environment && this.environment.name !== "client") return;
      this.emitFile({ type: "asset", fileName: MANIFEST_PATH.slice(1), source: json() });
    },
  };
}
