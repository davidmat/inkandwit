/**
 * What a new member is shown first (milestone 19, criterion 20; decision 848): where the Chrome
 * extension is installed from and the address a connector is added with, from the environment's
 * own configuration. That a second member's extension and connector reach only their own library
 * is shown in isolation.test.ts, which walks every route with each.
 */
import { Setup } from "@library/schema";
import { describe, expect, it } from "vitest";
import { call, createUser, testEnv } from "./helpers";

const STORE_ID = "abcdefghijklmnopabcdefghijklmnop";
const withStoreId = (id: string) => ({ ...testEnv, EXTENSION_STORE_ID: id }) as unknown as Env;

describe("where the extension and the connector are found", () => {
  it("names the connector's address, and no store page where the environment has no item", async () => {
    const { cookie } = await createUser();
    const response = await call("/setup", { cookie });
    expect(response.status).toBe(200);
    expect(Setup.parse(await response.json())).toEqual({
      extensionStore: null,
      connector: `${testEnv.MCP_ORIGIN}/mcp`,
    });
  });

  it("names the extension's page in the Chrome Web Store once the item's id is configured", async () => {
    const { cookie } = await createUser();
    const response = await call("/setup", { cookie }, withStoreId(` ${STORE_ID} `));
    expect(Setup.parse(await response.json()).extensionStore).toBe(
      `https://chromewebstore.google.com/detail/${STORE_ID}`,
    );
  });

  it("makes no link out of a value that is not an item's id", async () => {
    const { cookie } = await createUser();
    for (const id of ["", "not-an-id", `${STORE_ID}/../evil`, "ABCDEFGHIJKLMNOPABCDEFGHIJKLMNOP"]) {
      const response = await call("/setup", { cookie }, withStoreId(id));
      expect(Setup.parse(await response.json()).extensionStore, id).toBeNull();
    }
  });

  it("is the same for every member, and is not told to anyone signed out", async () => {
    const first = await createUser("First");
    const second = await createUser("Second");
    const answers = await Promise.all(
      [first, second].map(async ({ cookie }) => (await call("/setup", { cookie })).text()),
    );
    expect(answers[0]).toBe(answers[1]);
    for (const { id } of [first, second]) expect(answers[0]).not.toContain(id);
    expect((await call("/setup")).status).toBe(401);
  });
});
