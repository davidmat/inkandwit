/**
 * Where a new member is sent to install the extension (decision 848). `GET /setup` makes the
 * Chrome Web Store link from the API Worker's `EXTENSION_STORE_ID`, so production's configuration
 * has to name the item, and the deploy must not blank it: until this test, production got the ID
 * only from a repository variable that was never set, and would have shown no store link.
 */
import { readFileSync } from "node:fs";
import { parse } from "jsonc-parser";
import { describe, expect, it } from "vitest";

type Vars = { vars?: Record<string, unknown> };

const config = parse(
  readFileSync(new URL("../apps/api/wrangler.jsonc", import.meta.url), "utf8"),
) as Vars & { env: Record<string, Vars> };

const deploy = readFileSync(
  new URL("../.github/workflows/deploy-environment.yml", import.meta.url),
  "utf8",
);

const storeId = (place: Vars) => String(place.vars?.EXTENSION_STORE_ID ?? "");

describe("the Chrome Web Store item", () => {
  it("is named by production's configuration, as an origin the API accepts too", () => {
    const id = storeId(config.env.production as Vars);
    expect(id).toMatch(/^[a-p]{32}$/);
    const origins = String(config.env.production?.vars?.EXTENSION_ORIGINS).split(",");
    expect(origins).toContain(`chrome-extension://${id}`);
  });

  it("is named nowhere else: only production has an item in the store", () => {
    expect(storeId(config)).toBe("");
    expect(storeId(config.env.staging as Vars)).toBe("");
  });

  it("is replaced by the deploy only when the repository variable is set", () => {
    const line = deploy.split("\n").find((text) => text.includes("EXTENSION_STORE_ID"));
    // The shell's `:+` form is nothing at all while the variable is empty. A plain `--var` with
    // the variable's value would pass an empty one over the configured ID.
    const onlyWhenSet = /\$\{STORE_ID:\+--var "EXTENSION_STORE_ID:\$\{STORE_ID\}"\}/;
    expect(line).toMatch(onlyWhenSet);
    expect(line?.replace(onlyWhenSet, "")).not.toContain("EXTENSION_STORE_ID");
  });
});
