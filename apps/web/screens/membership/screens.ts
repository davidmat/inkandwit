/** The screens of Membership and its parts: the account, who the member is, what is theirs. */
import type { Screen, Title } from "../screen.ts";

export const membershipScreens: Screen[] = [
  // Membership shows one part at a time, named in the address (decision 826): the card first.
  { name: "membership", path: "/membership", states: ["ready"] },
  { name: "membership-librarian", path: "/membership?section=librarian", states: ["ready"] },
  {
    // A line that is too long is not saved, and the field says which one it is (#939).
    name: "membership-librarian-refused",
    path: "/membership?section=librarian",
    states: ["ready"],
    act: async (page) => {
      const interests = page.getByLabel("Interests (one per line)");
      await interests.fill(`AI agents\n${"the history of computing ".repeat(5)}`);
      await interests.blur();
      await page.getByText(/Line 2 is longer/).waitFor();
    },
  },
  {
    // The one line a member sees while the Librarian rests (decision 840).
    name: "membership-resting",
    path: "/membership?section=librarian",
    states: ["member"],
  },
  { name: "membership-publicist", path: "/membership?section=publicist", states: ["ready"] },
  {
    // What the Librarian knows about the member, then the interest profile.
    name: "membership-memories",
    path: "/membership?section=about-you",
    states: ["ready", "empty"],
  },
  {
    // Forgetting one asks first, in its row (#946).
    name: "membership-memories-forget",
    path: "/membership?section=about-you",
    states: ["ready"],
    act: async (page) => {
      await page
        .getByRole("button", { name: /^Forget: / })
        .first()
        .click();
      await page.getByRole("button", { name: "Keep it" }).waitFor();
    },
  },
  {
    // What the Librarian's runs did, with no cost (decision 840).
    name: "membership-runs",
    path: "/membership?section=runs",
    states: ["ready", "empty"],
  },
  { name: "membership-device", path: "/membership?section=device", states: ["ready", "offline"] },
  {
    // Invitations left and sent (`ready`), and a new member's three (`empty`).
    name: "membership-invitations",
    path: "/membership?section=invitations",
    states: ["ready", "empty"],
  },
  {
    name: "membership-connections",
    path: "/membership?section=connections",
    states: ["ready"],
  },
  {
    // The archives of a library, shown once they are asked for.
    name: "membership-data",
    path: "/membership?section=data",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Show my archives" }).click();
      await page.getByRole("list", { name: "Your archives" }).waitFor();
    },
  },
  {
    // A confirmed address (`ready`), one waiting for its link (`member`), none yet (`empty`).
    name: "membership-email",
    path: "/membership?section=account",
    states: ["ready", "member", "empty"],
  },
  {
    // Two passkeys and the admin's note (`ready`), a member's passkeys and Google account
    // (`member`), a new member's only passkey (`empty`), a member who signs in with Google
    // alone (`google`).
    name: "membership-ways",
    path: "/membership?section=account",
    states: ["ready", "member", "empty", "google"],
    act: async (page) => {
      await page.evaluate(() =>
        document.querySelector("#ways-section")?.scrollIntoView({ block: "start" }),
      );
    },
  },
  {
    // Removing a passkey asks first, in its row.
    name: "membership-ways-remove",
    path: "/membership?section=account",
    states: ["ready"],
    act: async (page) => {
      await page.evaluate(() =>
        document.querySelector("#ways-section")?.scrollIntoView({ block: "start" }),
      );
      await page.getByRole("button", { name: /^Remove passkey 2/ }).click();
      await page.getByRole("button", { name: "Keep it" }).waitFor();
    },
  },
  {
    // A member who signs in with Google alone is asked to continue with Google before a change.
    name: "membership-ways-confirm",
    path: "/membership?section=account",
    states: ["google"],
    act: async (page) => {
      await page.evaluate(() =>
        document.querySelector("#ways-section")?.scrollIntoView({ block: "start" }),
      );
      await page.getByRole("button", { name: "Add a passkey" }).click();
      await page.getByRole("button", { name: "Continue with Google" }).waitFor();
    },
  },
  {
    // An admin's account cannot be deleted (`ready`); a member's asks for its name (`member`),
    // and names Google as the way back for one who signs in with it alone (`google`).
    name: "membership-delete",
    path: "/membership?section=account",
    states: ["ready", "member", "google"],
    act: async (page) => {
      await page.evaluate(() =>
        document.querySelector("#delete-account-section")?.scrollIntoView({ block: "start" }),
      );
    },
  },
];

/** The tab's title at each address above (decision 785); a name comes from the demo data. */
export const membershipTitles: Title[] = [
  ["/membership", "Membership · Ink & Wit"],
  ["/membership?section=librarian", "The Librarian · Membership · Ink & Wit"],
  ["/membership?section=about-you", "About you · Membership · Ink & Wit"],
  ["/membership?section=publicist", "The Publicist · Membership · Ink & Wit"],
  ["/membership?section=runs", "The Librarian's runs · Membership · Ink & Wit"],
  ["/membership?section=invitations", "Invitations · Membership · Ink & Wit"],
  ["/membership?section=connections", "Extension and assistants · Membership · Ink & Wit"],
  ["/membership?section=data", "Your data · Membership · Ink & Wit"],
  ["/membership?section=account", "Account · Membership · Ink & Wit"],
  ["/membership?section=device", "This device · Membership · Ink & Wit"],
];
