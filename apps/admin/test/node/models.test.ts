import type { AiCatalogueModel } from "@library/schema";
import { describe, expect, it } from "vitest";
import { NOISE, rankedModels } from "../../src/models";

const model = (name: string, price: number, score?: number): AiCatalogueModel => ({
  model: name,
  label: name,
  provider: "P",
  kind: "chat",
  price: { input: price, output: price },
  ...(score === undefined
    ? {}
    : {
        scores: {
          summarise: { score, cases: 24, run: "0a1b2c3d", date: "2026-12-09", version: "v" },
        },
      }),
});

describe("the order of a workload's models (decision 1809)", () => {
  it("is by score where the scores differ by more than noise, else by price", () => {
    const order = rankedModels(
      [
        model("dear-best", 10, 0.963),
        model("unscored-dear", 8),
        model("cheap-as-good", 1, 0.963 - NOISE / 2),
        model("unscored-cheap", 2),
        model("worse", 0.1, 0.85),
      ],
      "chat",
      "summarise",
    ).map((m) => m.model);
    expect(order).toEqual([
      "cheap-as-good",
      "dear-best",
      "worse",
      "unscored-cheap",
      "unscored-dear",
    ]);
  });
});
