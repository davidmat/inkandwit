/** The screens of Chat, the Bulletin and the activity log. */
import type { Screen, Title } from "../screen.ts";

export const librarianScreens: Screen[] = [
  { name: "chat", path: "/chat", states: ["ready", "empty", "error"] },
  { name: "bulletin", path: "/bulletin", states: ["ready", "empty", "error"] },
  { name: "bulletin-history", path: "/bulletin?history=true", states: ["ready"] },
  {
    name: "bulletin-recall-answer",
    path: "/bulletin",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Show the answer" }).click();
    },
  },
  {
    name: "chat-working",
    path: "/chat",
    states: ["ready"],
    act: async (page) => {
      await page.getByLabel("Message the Librarian").fill("When is my talk in Ghent?");
      await page.getByRole("button", { name: "Send" }).click();
      await page.getByText("Writing…").waitFor();
    },
  },
  {
    // A message that was refused says so over the field, which keeps the words (#918).
    name: "chat-refused",
    path: "/chat",
    states: ["ready"],
    act: async (page) => {
      await page.getByLabel("Message the Librarian").fill("What did I save about sleep?");
      await page.getByRole("button", { name: "Send" }).click();
      await page.locator(".chat-compose [role=alert]").waitFor();
    },
  },
  {
    // A longer text than Chat takes, and an answer that stopped on the way (#918, #919).
    name: "chat-cut-short",
    path: "/chat",
    states: ["ready"],
    act: async (page) => {
      const field = page.getByLabel("Message the Librarian");
      await field.fill("List what I have read about undo.");
      await page.getByRole("button", { name: "Send" }).click();
      await page.getByRole("button", { name: "Ask again" }).waitFor();
      await field.fill("A page somebody pasted whole. ".repeat(140));
      await page.locator(".chat-count.over").waitFor();
    },
  },
  {
    // An answer that stopped at its length, over the many changes its run made (#919, #925).
    name: "chat-at-length",
    path: "/chat",
    states: ["ready"],
    act: async (page) => {
      await page.getByLabel("Message the Librarian").fill("Tag and sum up all I have on undo.");
      await page.getByRole("button", { name: "Send" }).click();
      await page.getByRole("button", { name: "Ask for the rest" }).waitFor();
    },
  },
  { name: "activity", path: "/activity", states: ["ready", "empty"] },
];

/** The tab's title at each address above (decision 785); a name comes from the demo data. */
export const librarianTitles: Title[] = [
  ["/chat", "Chat · Ink & Wit"],
  ["/bulletin", "Bulletin · Ink & Wit"],
  ["/bulletin?history=true", "Bulletin · Ink & Wit"],
  ["/activity", "Activity · Ink & Wit"],
];
