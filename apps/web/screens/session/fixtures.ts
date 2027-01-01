/** The demo library's part for who is signed in, and the ways in and out. */
import type { Setup } from "@library/schema";

/** Where the extension and the connector are found, as production answers (decision 848). */
export const SETUP: Setup = {
  extensionStore: "https://chromewebstore.google.com/detail/abcdefghijklmnopabcdefghijklmnop",
  connector: "https://mcp.inkandwit.app/mcp",
};
