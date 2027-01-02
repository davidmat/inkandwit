/**
 * What the bench asks of a model for each workload, as a fingerprint (#1052): one fixed sample is
 * put through the workload's own scorer with a stand-in model, and the requests it makes, with
 * their prompts, lengths and format, are hashed. The scorers call the functions the app calls, so
 * a change of a prompt or a limit in `packages/ai` changes the fingerprint, and every score made
 * before it says so. `prompts.json` in `packages/ai` holds the
 * fingerprints of today; a test compares them.
 */
import { type Runner, settingOf, WORKLOADS, type Workload, type WorkloadConfig } from "@library/ai";
import { candidateModels, Meter } from "./candidate";
import type { BenchWorkload, CaseOf, SharedOf } from "./cases";
import { type ScoreContext, scoreCase } from "./scoring";

/** Names no provider has: what is asked does not depend on the model. */
const SAMPLE_MODEL = "@cf/sample/model";
const price = { input: 0, output: 0 };
const SAMPLE_CONFIG: WorkloadConfig = {
  eurPerUsd: 1,
  providers: {},
  decide: { model: SAMPLE_MODEL, caseField: "state" },
  embed: { model: SAMPLE_MODEL, protocol: "workers-ai", dimensions: 3, minSimilarity: 0.5 },
  watch: { model: SAMPLE_MODEL, protocol: "gemini" },
  transcribe: { model: SAMPLE_MODEL, chunkBytes: 1_048_576 },
  websearch: { model: "sample", limit: 8 },
  repair: { model: SAMPLE_MODEL },
  summarise: { model: SAMPLE_MODEL },
  relate: { model: SAMPLE_MODEL },
  agent: { model: SAMPLE_MODEL },
  describe: { model: SAMPLE_MODEL },
  recipe: { model: SAMPLE_MODEL },
  prices: Object.fromEntries(WORKLOADS.map((w) => [w, price])) as WorkloadConfig["prices"],
};

const PASSAGE = "A hive on a roof needs water nearby, or the bees will find a neighbour's pool.";
const OTHER = "Bees that have no water close by visit the pools of the neighbours.";

const SAMPLES: { [W in BenchWorkload]: { cases: CaseOf[W][]; shared: SharedOf[W] } } = {
  decide: {
    cases: [
      {
        id: "item",
        kind: "enrichment",
        item: {
          title: "Bees in town",
          url: "https://example.com/bees",
          type: "article",
          typeSettled: false,
          text: PASSAGE,
        },
        summary: "A rooftop hive needs water close by.",
        keyPoints: ["Water near the hive"],
        tags: ["bees"],
        topics: ["Urban farming"],
        ownerTopics: [],
        expected: {},
      },
      {
        id: "pair",
        kind: "links",
        source: { quote: PASSAGE, note: null, itemTitle: "Bees in town" },
        candidates: [{ kind: "highlight", id: "a", title: "A roof garden", text: OTHER }],
        expected: {},
      },
    ],
    shared: null,
  },
  repair: {
    cases: [
      {
        id: "sample",
        url: "https://example.com/bees",
        html: `<h1>Bees in town</h1><p>${PASSAGE}</p>`,
        anchors: ["Bees in town"],
      },
    ],
    shared: null,
  },
  summarise: {
    cases: [
      {
        id: "sample",
        item: {
          title: "Bees in town",
          url: "https://example.com/bees",
          type: "article",
          text: PASSAGE,
        },
        owner: { topics: ["Urban farming"], recent: ["Roofs are warm places"] },
        expect: { language: "en", mentions: [] },
      },
    ],
    shared: null,
  },
  relate: {
    cases: [{ id: "sample", a: PASSAGE, b: OTHER, relation: "supports" }],
    shared: {
      relationTypes: [
        { key: "supports", name: "Supports", definition: "One gives evidence for the other." },
      ],
    },
  },
  watch: {
    cases: [
      {
        id: "sample",
        url: "https://www.youtube.com/watch?v=sample",
        title: "Bees in town",
        mentions: ["hive"],
      },
    ],
    shared: null,
  },
  transcribe: {
    cases: [{ id: "sample", kind: "spoken", page: "bees", language: "en", text: PASSAGE }],
    shared: null,
  },
  embed: {
    cases: [{ id: "sample", text: "water for bees", relevant: ["a"] }],
    shared: { documents: [{ id: "a", text: PASSAGE }] },
  },
  agent: {
    cases: [
      {
        id: "sample",
        question: "What does a hive need?",
        cite: ["a"],
        mentions: ["water"],
      },
    ],
    shared: { shelf: [{ id: "a", title: "Bees in town", text: PASSAGE }] },
  },
  websearch: {
    cases: [{ id: "sample", query: "bees in town", expectUrl: "https://example.com/bees" }],
    shared: null,
  },
  describe: {
    cases: [
      {
        id: "sample",
        page: "bees",
        pageTitle: "Bees in town",
        imageUrl: "https://example.com/hive.png",
        caption: "A hive on a roof",
        keywords: ["hive"],
      },
    ],
    shared: null,
  },
  recipe: {
    cases: [
      {
        id: "sample",
        url: "https://example.com/",
        html: '<ul><li><a href="/bees">Bees in town</a></li></ul>',
        outline: 'ul > li > a "Bees in town"',
        known: [],
        whole: false,
      },
    ],
    shared: null,
  },
};

/**
 * An answer good enough for the calls that follow it: a summary's first call, the questions about a
 * pair, and words for everything else.
 */
const ANSWER = JSON.stringify({
  summary: "A rooftop hive needs water close by.",
  keyPoints: ["Water near the hive", "Bees find pools", "Roofs work"],
  language: "en",
  tags: ["bees"],
  topics: [],
  whyItMatters: "You grow food in town.",
  related_0: { value: true },
  relation_0: { value: "supports" },
  answers: { related_0: true, relation_0: "supports" },
});

/** The requests a workload's sample makes, in order. */
export async function asked<W extends BenchWorkload>(workload: W): Promise<unknown[]> {
  const requests: unknown[] = [];
  const runner: Runner = async (_model, body, name) => {
    requests.push({ workload: name, body });
    return name === "embed" ? { data: [[1, 0, 0]] } : { response: ANSWER };
  };
  const sample = SAMPLES[workload];
  const ctx: ScoreContext<W> = {
    models: candidateModels(
      SAMPLE_CONFIG,
      workload as Workload,
      settingOf(SAMPLE_CONFIG, workload),
      runner,
      new Meter(),
    ),
    shared: sample.shared,
    judge: null,
    media: {
      audio: async () => new Uint8Array([1, 2, 3]),
      image: async () => ({ mediaType: "image/png", data: new Uint8Array([1, 2, 3]) }),
    },
    documentVectors: [[1, 0, 0]],
  };
  for (const c of sample.cases) await scoreCase(workload, c, ctx);
  if (!requests.length) throw new Error(`the sample of ${workload} asks nothing`);
  return requests;
}

export type Fingerprints = Record<BenchWorkload, string>;

/** Twelve characters for what each workload is asked. */
export async function fingerprints(): Promise<Fingerprints> {
  const out: Partial<Fingerprints> = {};
  for (const workload of Object.keys(SAMPLES) as BenchWorkload[]) {
    const bytes = new TextEncoder().encode(JSON.stringify(await asked(workload)));
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    out[workload] = [...hash.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  return out as Fingerprints;
}
