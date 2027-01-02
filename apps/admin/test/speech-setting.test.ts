import type { AiCatalogueModel, AiSetting } from "@library/schema";
import { describe, expect, it } from "vitest";
import { settingFromForm } from "../src/models";

const price = { input: 8.55, output: 0 };
const whisper: AiSetting = { kind: "speech", model: "a", chunkBytes: 1_048_576, price };
const entry: AiCatalogueModel = {
  model: "b",
  label: "B",
  provider: "P",
  kind: "speech",
  protocol: "deepgram",
  chunkBytes: 4_194_304,
  price: { input: 86.67, output: 0 },
};

describe("a speech model's setting", () => {
  it("is asked as the catalogue says, and no longer as the one before it", () => {
    const chosen = settingFromForm({ model: "b" }, whisper, [entry], 1024);
    expect(chosen).toEqual({
      kind: "speech",
      model: "b",
      protocol: "deepgram",
      chunkBytes: 4_194_304,
      price: entry.price,
    });
    const back = settingFromForm(
      { model: "a" },
      chosen as AiSetting,
      [{ ...entry, model: "a", protocol: undefined }],
      1024,
    );
    expect(back).not.toHaveProperty("protocol");
  });

  it("of a model typed in is asked as the form says", () => {
    const typed = { other: "1", name: "c", protocol: "xai" };
    expect(settingFromForm(typed, whisper, [entry], 1024)).toMatchObject({
      model: "c",
      protocol: "xai",
    });
  });
});
