/**
 * What a new member is shown first (milestone 19, criterion 20; decision 848): where the Chrome
 * extension is installed from and the address a connector is added with. Both are facts of the
 * environment, from its configuration, and the same for every member.
 */
import type { Setup } from "@library/schema";

/** A Chrome Web Store item's id: 32 letters from a to p. */
const STORE_ID = /^[a-p]{32}$/;

export function setup(env: Pick<Env, "MCP_ORIGIN" | "EXTENSION_STORE_ID">): Setup {
  const id = env.EXTENSION_STORE_ID?.trim() ?? "";
  return {
    // Only production has an item in the store (decision 501); elsewhere the extension is loaded
    // unpacked, and the app links to the guide instead.
    extensionStore: STORE_ID.test(id) ? `https://chromewebstore.google.com/detail/${id}` : null,
    connector: `${new URL(env.MCP_ORIGIN).origin}/mcp`,
  };
}
