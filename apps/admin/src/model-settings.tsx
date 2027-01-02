/** Models: the model behind each workload, and the forms that change it (`models.ts` reads them). */
import {
  AI_EFFORTS,
  AI_SPEECH_PROTOCOLS,
  type AiCatalogueModel,
  type AiSetting,
  type AiSettings,
  type AiWorkloadState,
  type Failed,
  type WebSearchTrial,
} from "@library/schema";
import type { FC } from "hono/jsx";
import { Fresh } from "./fresh";
import { When } from "./layout";
import { modelOption, PRICE_UNIT, rankedModels } from "./models";
import type { Typed } from "./route";
import { Sure } from "./sure";
import { EFFORT_WORDS, FEATURES } from "./words";

const labelOf = (catalogue: AiCatalogueModel[], model: string) =>
  catalogue.find((m) => m.model === model)?.label ?? model;

const SPEECH_WORDS = { whisper: "As Whisper", deepgram: "As Deepgram", xai: "As xAI" };

const OtherFields: FC<{ current: AiSetting; typed: Typed }> = ({ current, typed }) => {
  switch (current.kind) {
    case "decision":
      return (
        <label>
          Where the case goes
          <select name="caseField">
            <option value="input" selected={(typed.caseField ?? current.caseField) === "input"}>
              In “input”
            </option>
            <option value="state" selected={(typed.caseField ?? current.caseField) === "state"}>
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
              <option
                value="workers-ai"
                selected={(typed.protocol ?? current.protocol) === "workers-ai"}
              >
                Workers AI
              </option>
              <option value="openai" selected={(typed.protocol ?? current.protocol) === "openai"}>
                OpenAI
              </option>
            </select>
          </label>
          <label>
            Dimensions
            <input
              type="number"
              name="dimensions"
              min="1"
              step="1"
              value={typed.dimensions ?? current.dimensions}
            />
          </label>
          <label>
            Least similarity for a match
            <input
              type="number"
              name="minSimilarity"
              min="-1"
              max="1"
              step="any"
              value={typed.minSimilarity ?? current.minSimilarity}
            />
          </label>
        </>
      );
    case "speech":
      return (
        <>
          <label>
            How it is asked
            <select name="protocol">
              {AI_SPEECH_PROTOCOLS.map((protocol) => (
                <option
                  value={protocol}
                  selected={(typed.protocol ?? current.protocol ?? "whisper") === protocol}
                >
                  {SPEECH_WORDS[protocol]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Bytes of audio per request
            <input
              type="number"
              name="chunkBytes"
              min="1"
              step="1"
              value={typed.chunkBytes ?? current.chunkBytes}
            />
          </label>
        </>
      );
    case "search":
      return (
        <label>
          Results per search
          <input
            type="number"
            name="limit"
            min="1"
            max="10"
            step="1"
            value={typed.limit ?? current.limit}
          />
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
        none="As set by default, else as the model does by itself"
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

/** How far the embedding of every library is, or how the last one ended. */
const Reembedding: FC<{ settings: AiSettings }> = ({ settings }) => {
  const { reembed, catalogue } = settings;
  if (!reembed) return <p role="status">No library is being re-embedded.</p>;
  return (
    <p role="status">
      {reembed.running ? (
        <>
          Re-embedding every library with {labelOf(catalogue, reembed.model)}: {reembed.done} of{" "}
          {reembed.total} done.
        </>
      ) : (
        <>
          Every library was re-embedded with {labelOf(catalogue, reembed.model)},{" "}
          <When at={reembed.finishedAt} />.
        </>
      )}
    </p>
  );
};

/** The one part of Models that changes by itself, as a page of its own: Models has fields (#763). */
export const ReembedPage: FC<{ settings: AiSettings; live: boolean }> = ({ settings, live }) => (
  <>
    <header class="head">
      <div>
        <p class="muted">
          <a class="alone" href="/models#embed">
            Models
          </a>
        </p>
        <h1>Re-embedding</h1>
        <Fresh path="/models/progress" live={live} busy={settings.reembed?.running === true} />
      </div>
    </header>
    <Reembedding settings={settings} />
  </>
);

const AGAIN = "Embed every library again, which takes hours and is paid for";

const Workload: FC<{
  state: AiWorkloadState;
  settings: AiSettings;
  refused?: { failed: Failed; typed?: Typed };
  trial?: WebSearchTrial;
}> = ({ state, settings, refused, trial }) => {
  // What was typed into the form that was refused: the one for a model that is not on the list,
  // or the one with the list.
  const typed = refused?.typed ?? {};
  const other = typed.other ? typed : {};
  const list = typed.other ? {} : typed;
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
      {refused ? (
        <p class="error" role="alert">
          {refused.failed.error}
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
              <option value={m.model} selected={m.model === (list.model || current.model)}>
                {modelOption(m, workload)}
              </option>
            ))}
          </select>
        </label>
        {takesFallback ? (
          <label>
            Fallback, when the model fails
            <select name="fallback">
              <option value="" selected={!(list.fallback ?? fallback)}>
                None
              </option>
              {models.map((m) => (
                <option value={m.model} selected={m.model === (list.fallback ?? fallback)}>
                  {m.label} ({m.provider})
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <EffortFields current={current} workload={workload} />
        {workload === "embed" ? <Sure>{AGAIN}</Sure> : null}
        <button class="primary" type="submit">
          Use this model
        </button>
      </form>
      {state.changed ? (
        <form method="post" action={`${action}/reset`}>
          {workload === "embed" ? <Sure>{AGAIN}</Sure> : null}
          <button type="submit">
            Reset to the default ({labelOf(settings.catalogue, state.default.model)})
          </button>
        </form>
      ) : null}
      <details open={Boolean(typed.other)}>
        <summary>A model that is not on the list</summary>
        <form method="post" action={action} class="row">
          <input type="hidden" name="other" value="1" />
          <label>
            Model name, as the gateway knows it
            <input
              type="text"
              name="name"
              maxlength={200}
              value={other.name ?? ""}
              required
              autocomplete="off"
            />
          </label>
          <OtherFields current={current} typed={other} />
          <label>
            Price in ({PRICE_UNIT[state.kind]})
            <input
              type="number"
              name="priceInput"
              min="0"
              step="any"
              value={other.priceInput ?? current.price.input}
            />
          </label>
          <label>
            Price out
            <input
              type="number"
              name="priceOutput"
              min="0"
              step="any"
              value={other.priceOutput ?? current.price.output}
            />
          </label>
          {takesFallback ? (
            <label>
              Fallback model name
              <input
                type="text"
                name="fallback"
                maxlength={200}
                value={other.fallback ?? ""}
                autocomplete="off"
              />
            </label>
          ) : null}
          <EffortFields current={current} workload={workload} />
          {workload === "embed" ? <Sure>{AGAIN}</Sure> : null}
          <button type="submit">Use this model</button>
        </form>
      </details>
      {workload === "embed" ? (
        <>
          <p class="notice">
            Changing this model re-embeds every library, which takes a while and is paid for in
            embedding calls. The model must write vectors of {settings.embedDimensions} dimensions.
          </p>
          {reembed ? <Reembedding settings={settings} /> : null}
          {reembed?.running ? (
            <p>
              <a class="alone" href="/models/progress">
                Watch how far it is
              </a>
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
              <input
                type="search"
                name="query"
                minlength={2}
                maxlength={300}
                value={typed.query ?? ""}
                required
              />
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
  refused?: { workload: string; failed: Failed; typed?: Typed };
  trial?: WebSearchTrial;
}> = ({ settings, refused, trial }) => (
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
        {...(refused?.workload === state.workload ? { refused } : {})}
        {...(trial && state.workload === "websearch" ? { trial } : {})}
      />
    ))}
  </>
);
