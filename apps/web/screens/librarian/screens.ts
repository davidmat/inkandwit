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
  { name: "activity", path: "/activity", states: ["ready", "empty"] },
];

/** The tab's title at each address above (decision 785); a name comes from the demo data. */
export const librarianTitles: Title[] = [
  ["/chat", "Chat · Ink & Wit"],
  ["/bulletin", "Bulletin · Ink & Wit"],
  ["/bulletin?history=true", "Bulletin · Ink & Wit"],
  ["/activity", "Activity · Ink & Wit"],
];
