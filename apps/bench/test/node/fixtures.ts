import type { Runner, WorkloadConfig, WorkloadSetting } from "@library/ai";
import { candidateModels, Meter } from "../../src/candidate";
import type { Media } from "../../src/scoring";

/** The app's configuration as the bench gets it from BenchService, in short. */
export const BASE: WorkloadConfig = {
  eurPerUsd: 1,
  providers: { google: "google-ai-studio" },
  decide: { model: "@cf/test/decider", caseField: "state" },
  embed: { model: "@cf/test/embedder", protocol: "workers-ai", dimensions: 3, minSimilarity: 0.5 },
  watch: { model: "google/video", protocol: "gemini" },
  transcribe: { model: "@cf/test/whisper", chunkBytes: 1_048_576 },
  websearch: { model: "exa", limit: 8 },
  repair: { model: "@cf/test/chat" },
  summarise: { model: "@cf/test/chat", fallback: "@cf/test/fallback" },
  relate: { model: "@cf/test/chat" },
  agent: { model: "@cf/test/chat" },
  describe: { model: "@cf/test/chat" },
  recipe: { model: "@cf/test/chat" },
  prices: {
    decide: { input: 1, output: 0 },
    embed: { input: 1, output: 0 },
    repair: { input: 1, output: 1 },
    summarise: { input: 1, output: 1 },
    relate: { input: 1, output: 1 },
    watch: { input: 1, output: 1 },
    transcribe: { input: 1, output: 0 },
    websearch: { input: 1, output: 0 },
    agent: { input: 1, output: 1 },
    describe: { input: 1, output: 1 },
    recipe: { input: 1, output: 1 },
  },
};

export const chat = (model: string, price = { input: 2, output: 4 }): WorkloadSetting => ({
  kind: "chat",
  model,
  price,
});

/** A chat reply in Workers AI's shape. */
export const say = (text: string) => ({ response: text });

export function modelsWith(
  workload: Parameters<typeof candidateModels>[1],
  setting: WorkloadSetting,
  runner: Runner,
) {
  const meter = new Meter();
  return { models: candidateModels(BASE, workload, setting, runner, meter), meter };
}

export const noMedia: Media = {
  audio: async () => new Uint8Array([1, 2, 3]),
  image: async () => ({ mediaType: "image/png", data: new Uint8Array([1, 2, 3]) }),
};
