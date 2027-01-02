/**
 * The Models page's forms (decision 179): from what the admin picked to the `AiSetting` the
 * service is asked to store. The pages run no script, so what a page with script would work out
 * in the browser is worked out here.
 */
import {
  AI_EFFORTS,
  AI_SPEECH_PROTOCOLS,
  type AiCatalogueModel,
  type AiModelKind,
  type AiScore,
  type AiSetting,
  type AiWorkload,
  aiTakesEffort,
} from "@library/schema";
import { EFFORT_WORDS } from "./words";

/** Scores closer than this are not a difference a bench run can show (docs/test-bench.md). */
export const NOISE = 0.03;

/**
 * A workload's models, best first (decision 400): those whose scores are too close to tell apart
 * come cheapest first, and the unscored ones last, by price.
 */
export function rankedModels(
  catalogue: AiCatalogueModel[],
  kind: AiModelKind,
  workload: AiWorkload,
): AiCatalogueModel[] {
  const score = (m: AiCatalogueModel) => m.scores?.[workload]?.score ?? -1;
  const cost = (m: AiCatalogueModel) => m.price.input + m.price.output;
  const left = catalogue
    .filter((m) => m.kind === kind)
    .sort((a, b) => score(b) - score(a) || cost(a) - cost(b));
  const ranked: AiCatalogueModel[] = [];
  while (left[0]) {
    const top = score(left[0]);
    const tied = left.filter((m) => top - score(m) < NOISE).length;
    ranked.push(...left.splice(0, tied).sort((a, b) => cost(a) - cost(b)));
  }
  return ranked;
}

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });

/** A score with what it rests on: how many cases, when, and whether the app still asks the same. */
function scoreWords(score: AiScore, workload: AiWorkload): string {
  const cases = `${score.cases} ${workload === "agent" ? "questions without tools" : "cases"}`;
  return [
    `${score.score.toFixed(2)} on ${cases}, ${DAY.format(Date.parse(score.date))}`,
    ...(score.effort ? [`thinking: ${EFFORT_WORDS[score.effort].toLowerCase()}`] : []),
    ...(score.older ? ["measured on an older prompt"] : []),
  ].join(", ");
}

const dollars = (n: number) => `$${n < 1 ? Number(n.toPrecision(2)) : Number(n.toFixed(2))}`;

/** What the picker shows for a model: its name, provider, score on this workload and price. */
export function modelOption(m: AiCatalogueModel, workload: AiWorkload): string {
  const score = m.scores?.[workload];
  const parts = [`${m.label} (${m.provider})`];
  parts.push(score === undefined ? "not scored" : scoreWords(score, workload));
  if (m.kind === "search") parts.push(`${dollars(m.price.input / 1000)} per 1,000 searches`);
  else if (m.kind === "speech") parts.push(`${dollars((m.price.input * 3600) / 1e6)} per hour`);
  else if (m.price.output > 0)
    parts.push(`${dollars(m.price.input)} in, ${dollars(m.price.output)} out per M tokens`);
  else parts.push(`${dollars(m.price.input)} per M tokens`);
  return parts.join(" · ");
}

export const PRICE_UNIT: Record<AiModelKind, string> = {
  chat: "US dollars per million tokens",
  decision: "US dollars per million tokens",
  embedding: "US dollars per million tokens",
  video: "US dollars per million tokens",
  speech: "US dollars per million seconds of audio",
  search: "US dollars per million searches",
};

/** A setting for a model picked from the catalogue: its request options and list price. */
export function fromCatalogue(
  entry: AiCatalogueModel,
  current: AiSetting,
  embedDimensions: number,
): AiSetting {
  const price = entry.price;
  switch (current.kind) {
    case "chat": {
      // What is chosen with the model is not carried over from the one in use.
      const { fallback: _fallback, effort: _effort, chatEffort: _chat, ...rest } = current;
      return { ...rest, model: entry.model, price };
    }
    case "decision":
      return {
        ...current,
        model: entry.model,
        caseField: entry.caseField ?? current.caseField,
        price,
      };
    case "embedding": {
      // What a search is told goes with the model and the floor measured with it (#988).
      const { queryInstruction: _instruction, queryMinSimilarity: _floor, ...rest } = current;
      return {
        ...rest,
        ...(entry.queryInstruction ? { queryInstruction: entry.queryInstruction } : {}),
        ...(entry.queryMinSimilarity === undefined
          ? {}
          : { queryMinSimilarity: entry.queryMinSimilarity }),
        model: entry.model,
        protocol: entry.protocol === "openai" ? "openai" : "workers-ai",
        dimensions: entry.dimensions ?? embedDimensions,
        minSimilarity: entry.minSimilarity ?? current.minSimilarity,
        price,
      };
    }
    case "video":
      return { ...current, model: entry.model, price };
    case "speech": {
      const { protocol: _protocol, ...rest } = current;
      const protocol = AI_SPEECH_PROTOCOLS.find((p) => p === entry.protocol);
      return {
        ...rest,
        ...(protocol ? { protocol } : {}),
        model: entry.model,
        chunkBytes: entry.chunkBytes ?? current.chunkBytes,
        price,
      };
    }
    case "search":
      return { ...current, model: entry.model, limit: entry.limit ?? current.limit, price };
  }
}

type Form = Record<string, unknown>;
const text = (form: Form, name: string) => {
  const value = form[name];
  return typeof value === "string" ? value.trim() : "";
};
const number = (form: Form, name: string, otherwise: number) => {
  const value = text(form, name);
  return value === "" || Number.isNaN(Number(value)) ? otherwise : Number(value);
};

/**
 * The setting a posted form asks for, or why it asks for none. `model` names one from the
 * catalogue; `other` set, a model that is not on the list, with its options typed in. The service
 * checks the result again: this only shapes it.
 */
export function settingFromForm(
  form: Form,
  current: AiSetting,
  catalogue: AiCatalogueModel[],
  embedDimensions: number,
): AiSetting | { error: string } {
  let setting: AiSetting;
  if (text(form, "other")) {
    const model = text(form, "name");
    if (!model) return { error: "Give the model's name." };
    const price = {
      input: number(form, "priceInput", current.price.input),
      output: number(form, "priceOutput", current.price.output),
    };
    switch (current.kind) {
      case "chat": {
        const { fallback: _fallback, effort: _effort, chatEffort: _chat, ...rest } = current;
        setting = { ...rest, model, price };
        break;
      }
      case "decision":
        setting = {
          ...current,
          model,
          price,
          caseField: text(form, "caseField") === "state" ? "state" : "input",
        };
        break;
      case "embedding": {
        const { queryInstruction: _instruction, queryMinSimilarity: _floor, ...rest } = current;
        setting = {
          ...rest,
          model,
          price,
          protocol: text(form, "protocol") === "openai" ? "openai" : "workers-ai",
          dimensions: number(form, "dimensions", current.dimensions),
          minSimilarity: number(form, "minSimilarity", current.minSimilarity),
        };
        break;
      }
      case "speech":
        setting = {
          ...current,
          model,
          price,
          protocol: AI_SPEECH_PROTOCOLS.find((p) => p === text(form, "protocol")) ?? "whisper",
          chunkBytes: number(form, "chunkBytes", current.chunkBytes),
        };
        break;
      case "search":
        setting = { ...current, model, price, limit: number(form, "limit", current.limit) };
        break;
      case "video":
        setting = { ...current, model, price };
        break;
    }
  } else {
    const entry = catalogue.find((m) => m.model === text(form, "model") && m.kind === current.kind);
    if (!entry) return { error: "Choose a model from the list." };
    setting = fromCatalogue(entry, current, embedDimensions);
  }
  const fallback = text(form, "fallback");
  if (setting.kind === "chat" && fallback) setting = { ...setting, fallback };
  // A level says nothing to a model that takes none, so none is stored with one (decision 1801).
  if (setting.kind === "chat" && aiTakesEffort(setting.model)) {
    const level = (name: string) => AI_EFFORTS.find((effort) => effort === text(form, name));
    const effort = level("effort");
    const chatEffort = level("chatEffort");
    setting = {
      ...setting,
      ...(effort ? { effort } : {}),
      ...(chatEffort && chatEffort !== effort ? { chatEffort } : {}),
    };
  }
  return setting;
}
