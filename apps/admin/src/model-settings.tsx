/** Models: the model behind each workload, and the forms that change it (`models.ts` reads them). */
import {
  AI_EFFORTS,
  type AiCatalogueModel,
  type AiSetting,
  type AiSettings,
  type AiWorkloadState,
  type WebSearchTrial,
} from "@library/schema";
import type { FC } from "hono/jsx";
import { When } from "./layout";
import { modelOption, PRICE_UNIT, rankedModels } from "./models";
import { EFFORT_WORDS, FEATURES } from "./words";

const labelOf = (catalogue: AiCatalogueModel[], model: string) =>
  catalogue.find((m) => m.model === model)?.label ?? model;

const OtherFields: FC<{ current: AiSetting }> = ({ current }) => {
  switch (current.kind) {
    case "decision":
      return (
        <label>
          Where the case goes
          <select name="caseField">
            <option value="input" selected={current.caseField === "input"}>
              In “input”
            </option>
            <option value="state" selected={current.caseField === "state"}>
              In “state”
            </option>
          </select>
        </label>
      );
    case "embedding":
      return (
        <>
          <label>
            Protocol
            <select name="protocol">
              <option value="workers-ai" selected={current.protocol === "workers-ai"}>
                Workers AI
              </option>
              <option value="openai" selected={current.protocol === "openai"}>
                OpenAI
              </option>
            </select>
          </label>
          <label>
            Dimensions
            <input type="number" name="dimensions" min="1" step="1" value={current.dimensions} />
          </label>
          <label>
            Least similarity for a match
            <input
              type="number"
              name="minSimilarity"
              min="-1"
              max="1"
              step="any"
              value={current.minSimilarity}
            />
          </label>
        </>
      );
    case "speech":
      return (
        <label>
          Bytes of audio per request
          <input type="number" name="chunkBytes" min="1" step="1" value={current.chunkBytes} />
        </label>
      );
    case "search":
      return (
        <label>
          Results per search
          <input type="number" name="limit" min="1" max="10" step="1" value={current.limit} />
        </label>
      );
    default:
      return null;
  }
};

/** How hard the model thinks: sent to a model that takes a level, and kept from any other. */
const EffortFields: FC<{ current: AiSetting; workload: string }> = ({ current, workload }) => {
  if (current.kind !== "chat") return null;
  const Field: FC<{ name: string; label: string; none: string; value?: string | undefined }> = (
    field,
  ) => (
    <label>
      {field.label}
      <select name={field.name}>
        <option value="" selected={!field.value}>
          {field.none}
        </option>
        {AI_EFFORTS.map((effort) => (
          <option value={effort} selected={effort === field.value}>
            {EFFORT_WORDS[effort]}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <>
      <Field
        name="effort"
        label="How hard it thinks (Anthropic's models)"
        none="As the model does by itself"
        value={current.effort}
      />
      {workload === "agent" ? (
        <Field
          name="chatEffort"
          label="And for a Chat answer"
          none="The same"
          value={current.chatEffort}
        />
      ) : null}
    </>
  );
};

/** "thinks hard", for the line that says what is in use. */
const thinks = (current: AiSetting) =>
  current.kind === "chat" && current.effort
    ? `, thinking: ${EFFORT_WORDS[current.effort].toLowerCase()}${
        current.chatEffort ? ` (in Chat: ${EFFORT_WORDS[current.chatEffort].toLowerCase()})` : ""
      }`
    : "";

const Workload: FC<{
  state: AiWorkloadState;
  settings: AiSettings;
  error?: string;
  trial?: WebSearchTrial;
}> = ({ state, settings, error, trial }) => {
  const { workload, current } = state;
  const feature = FEATURES[workload];
  const models = rankedModels(settings.catalogue, state.kind, workload);
  const listed = models.some((m) => m.model === current.model);
  const fallback = current.kind === "chat" ? current.fallback : undefined;
  const takesFallback = current.kind === "chat" && workload !== "agent";
  const action = `/models/${workload}`;
  const heading = `workload-${workload}`;
  const reembed = settings.reembed;
  return (
    <section class="card workload" id={workload} aria-labelledby={heading}>
      <div>
        <h2 id={heading}>{feature.name}</h2>
        <p class="muted">{feature.does}</p>
      </div>
      <p class="now">
        Now: {labelOf(settings.catalogue, current.model)}
        {thinks(current)}
        {fallback ? `, falling back to ${labelOf(settings.catalogue, fallback)}` : ""}
        {state.changed ? (
          <>
            {" "}
            · chosen <When at={state.changed.at} />
          </>
        ) : (
          " · the default"
        )}
      </p>
      {error ? (
        <p class="error" role="alert">
          {error}
        </p>
      ) : null}
      <form method="post" action={action} class="row">
        <label>
          Model
          <select name="model" required>
            {listed ? null : (
              <option value="" selected>
                {current.model} (not on the list)
              </option>
            )}
            {models.map((m) => (
              <option value={m.model} selected={m.model === current.model}>
                {modelOption(m, workload)}
              </option>
            ))}
          </select>
        </label>
        {takesFallback ? (
          <label>
            Fallback, when the model fails
            <select name="fallback">
              <option value="" selected={!fallback}>
                None
              </option>
              {models.map((m) => (
                <option value={m.model} selected={m.model === fallback}>
                  {m.label} ({m.provider})
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <EffortFields current={current} workload={workload} />
        <button class="primary" type="submit">
          Use this model
        </button>
      </form>
      {state.changed ? (
        <form method="post" action={`${action}/reset`}>
          <button type="submit">
            Reset to the default ({labelOf(settings.catalogue, state.default.model)})
          </button>
        </form>
      ) : null}
      <details>
        <summary>A model that is not on the list</summary>
        <form method="post" action={action} class="row">
          <input type="hidden" name="other" value="1" />
          <label>
            Model name, as the gateway knows it
            <input type="text" name="name" maxlength={200} required autocomplete="off" />
          </label>
          <OtherFields current={current} />
          <label>
            Price in ({PRICE_UNIT[state.kind]})
            <input type="number" name="priceInput" min="0" step="any" value={current.price.input} />
          </label>
          <label>
            Price out
            <input
              type="number"
              name="priceOutput"
              min="0"
              step="any"
              value={current.price.output}
            />
          </label>
          {takesFallback ? (
            <label>
              Fallback model name
              <input type="text" name="fallback" maxlength={200} autocomplete="off" />
            </label>
          ) : null}
          <EffortFields current={current} workload={workload} />
          <button type="submit">Use this model</button>
        </form>
      </details>
      {workload === "embed" ? (
        <>
          <p class="notice">
            Changing this model re-embeds every library, which takes a while and is paid for in
            embedding calls. The model must write vectors of {settings.embedDimensions} dimensions.
          </p>
          {reembed ? (
            <p role="status">
              {reembed.running ? (
                <>
                  Re-embedding every library with {labelOf(settings.catalogue, reembed.model)}:{" "}
                  {reembed.done} of {reembed.total} done.
                </>
              ) : (
                <>
                  Every library was re-embedded with {labelOf(settings.catalogue, reembed.model)},{" "}
                  <When at={reembed.finishedAt} />.
                </>
              )}
            </p>
          ) : null}
          {reembed?.running ? (
            <form method="post" action="/models/embed/reembed">
              <button type="submit">Start re-embedding again</button>
            </form>
          ) : null}
        </>
      ) : null}
      {workload === "websearch" ? (
        <>
          <form method="post" action="/models/websearch/try" class="row">
            <label>
              Try one search, to see that the provider's key works
              <input type="search" name="query" minlength={2} maxlength={300} required />
            </label>
            <button type="submit">Search</button>
          </form>
          {trial ? (
            <div class="notice" role="status">
              {trial.ok ? (
                <>
                  <p>
                    {trial.provider} answered “{trial.query}” with {trial.results.length}{" "}
                    {trial.results.length === 1 ? "result" : "results"}.
                  </p>
                  <ul>
                    {trial.results.map((result) => (
                      <li>
                        {result.title} <span class="muted">{result.url}</span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p class="error">
                  {trial.provider} did not answer: {trial.error ?? "no reason given"}
                </p>
              )}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
};

export const ModelsPage: FC<{
  settings: AiSettings;
  error?: { workload: string; message: string };
  trial?: WebSearchTrial;
}> = ({ settings, error, trial }) => (
  <>
    <header class="head">
      <div>
        <h1>Models</h1>
        <p class="lede">
          The model behind each thing the app does with AI, for every account. A change is in use
          within seconds. Models are ranked by their score on the test bench.
        </p>
      </div>
    </header>
    {settings.workloads.map((state) => (
      <Workload
        state={state}
        settings={settings}
        {...(error?.workload === state.workload ? { error: error.message } : {})}
        {...(trial && state.workload === "websearch" ? { trial } : {})}
      />
    ))}
  </>
);
