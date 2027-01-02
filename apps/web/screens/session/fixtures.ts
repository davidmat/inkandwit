/** The demo library's part for who is signed in, and the ways in and out. */
import type { Announcement, Setup } from "@library/schema";
import { NOW } from "../make.ts";

/** Where the extension and the connector are found, as production answers (decision 848). */
export const SETUP: Setup = {
  extensionStore: "https://chromewebstore.google.com/detail/abcdefghijklmnopabcdefghijklmnop",
  connector: "https://mcp.inkandwit.app/mcp",
};

/** A message from the admin to every member (#760). */
export const ANNOUNCEMENT: Announcement = {
  id: "message-1",
  title: "Away for an hour on Sunday",
  words:
    "The app is being moved to a faster database on Sunday, from ten to eleven in the morning. Reading goes on as always; what you save in that hour arrives after it.\n\nWhat changed in the privacy policy: https://inkandwit.app/privacy",
  createdAt: NOW - 5 * 3_600_000,
};
