/** The screens of Add and Search. */
import type { Screen, Title } from "../screen.ts";

export const addScreens: Screen[] = [
  {
    name: "add-dialog",
    path: "/",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: /^Add/ }).first().click();
    },
  },
  {
    name: "add-links",
    path: "/",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: /^Add/ }).first().click();
      await page
        .getByRole("textbox")
        .first()
        .fill(
          [
            "example.com/essays/local-first",
            "https://example.com/essays/quiet-software",
            "https://github.com/example/tool",
            "https://example.org/feed.xml",
          ].join("\n"),
        );
      await page.getByRole("list", { name: "What Save does with each link" }).waitFor();
      await page.getByText("Already in your library").waitFor();
    },
  },
  {
    name: "search",
    path: "/search",
    states: ["ready", "empty", "loading"],
    act: async (page) => {
      const box = page.getByRole("searchbox").or(page.getByRole("textbox")).first();
      await box.fill("agent undo");
      await box.press("Enter");
    },
  },
  {
    name: "add-shortcut",
    path: "/share",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("dialog").waitFor();
    },
  },
];

/** The tab's title at each address above (decision 785); a name comes from the demo data. */
export const addTitles: Title[] = [
  ["/share", "Library · Ink & Wit"],
  ["/search", "Search · Ink & Wit"],
];
