/**
 * The Swift that is generated is current: the models from the API's OpenAPI document and the
 * colours from the design tokens, the names a fault is reported with, and the app's mark. `pnpm --filter @library/apple generate`
 * rewrites them.
 */
import { readFileSync, writeFileSync } from "node:fs";
import openapi from "@library/api-client/openapi.json" with { type: "json" };
import { APP_FAULTS, APP_FAULTS_A_DAY } from "@library/schema";
import { CONTRACT } from "@library/schema/contract";
import { describe, expect, it } from "vitest";
import tokens from "../../../docs/design/riso-tokens.json" with { type: "json" };
import { MARK } from "../../web/src/mark-path.ts";
import { swiftFaults, swiftModels, swiftTokens } from "../scripts/swift.ts";

const FILES = {
  "Models.swift": swiftModels(openapi as unknown as Parameters<typeof swiftModels>[0]),
  "Tokens.swift": swiftTokens(tokens as unknown as Parameters<typeof swiftTokens>[0]),
  "FaultNames.swift": swiftFaults(APP_FAULTS, CONTRACT, APP_FAULTS_A_DAY),
  "MarkPath.swift": `// Written by \`pnpm --filter @library/apple generate\` from apps/web/src/mark-path.ts.

nonisolated let MARK =
    "${MARK}"
`,
};

describe("the generated Swift", () => {
  for (const [name, swift] of Object.entries(FILES))
    it(`${name} is current`, () => {
      const file = new URL(`../Shared/Generated/${name}`, import.meta.url);
      if (process.env.UPDATE_GENERATED === "1") writeFileSync(file, swift);
      expect(readFileSync(file, "utf8"), "run the generate script").toBe(swift);
    });

  it("keeps a value of an enum it does not know, and says which fields it leaves out", () => {
    const swift = swiftModels(
      {
        components: {
          schemas: {
            Thing: {
              type: "object",
              properties: {
                id: { type: "string" },
                kind: { $ref: "#/components/schemas/Kind" },
                note: { type: ["string", "null"] },
                blob: {},
              },
              required: ["id", "kind", "note", "blob"],
            },
            Kind: { type: "string", enum: ["in_progress"] },
          },
        },
      },
      ["Thing"],
    );
    expect(swift).toContain("struct Thing: Codable, Hashable, Sendable, Identifiable");
    expect(swift).toContain("var note: String?");
    expect(swift).toContain("// blob: not read by the app.");
    expect(swift).toContain('static let inProgress = Kind(rawValue: "in_progress")');
  });
});
