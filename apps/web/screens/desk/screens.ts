/** The screens of the Writing desk: pitches and drafts. */
import type { Page } from "playwright";
import type { Screen, Title } from "../screen.ts";

/** Writes a sentence in the draft while its saves are answered as `answers` says. */
async function writeInDraft(page: Page, answers: "fails" | "elsewhere") {
  await page.evaluate((how) => localStorage.setItem("screens.draft", how), answers);
  const editor = page.getByRole("textbox", { name: "Draft" });
  await editor.evaluate((field: HTMLTextAreaElement) => {
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  });
  await editor.pressSequentially(" I have not turned one on since.");
  await editor.blur();
}

export const deskScreens: Screen[] = [
  { name: "desk", path: "/desk", states: ["ready", "empty"] },
  { name: "draft", path: "/desk/drafts/dr1", states: ["ready"] },
  {
    // A save that failed (decision 1540): the page says it at its top, where it says Saved, and a
    // notice says where the words are meanwhile.
    name: "draft-not-saved",
    path: "/desk/drafts/dr1",
    states: ["ready"],
    act: async (page) => {
      await writeInDraft(page, "fails");
      await page.getByText("Not saved", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Try again" }).waitFor();
    },
  },
  {
    // The draft was changed on another device meanwhile: what was written here is one of its own.
    name: "draft-elsewhere",
    path: "/desk/drafts/dr1",
    states: ["ready"],
    act: async (page) => {
      await writeInDraft(page, "elsewhere");
      await page.getByRole("link", { name: "Open the other one" }).waitFor();
      await page.waitForURL("**/desk/drafts/dr9");
    },
  },
  {
    name: "draft-menu",
    path: "/desk/drafts/dr1",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "More for this draft" }).click();
      await page.getByRole("button", { name: "Delete draft…" }).waitFor();
    },
  },
  {
    name: "draft-delete",
    path: "/desk/drafts/dr1",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "More for this draft" }).click();
      await page.getByRole("button", { name: "Delete draft…" }).click();
      await page.getByRole("dialog").waitFor();
    },
  },
  {
    name: "desk-new-draft",
    path: "/desk",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "New draft…" }).click();
      await page.getByRole("dialog").waitFor();
    },
  },
];

/** The tab's title at each address above (decision 785); a name comes from the demo data. */
export const deskTitles: Title[] = [
  ["/desk", "Writing desk · Ink & Wit"],
  ["/desk/drafts/dr1", "Software that leaves you alone · Writing desk · Ink & Wit"],
];
