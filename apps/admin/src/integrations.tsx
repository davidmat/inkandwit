/**
 * The Integrations page (milestone 19, criterion 16; decision 844): the outside services the app
 * calls through its integrations gateway, each with its switch, how it last answered, and its
 * calls of today and of the last seven days. Nothing here names a member or holds a word from a
 * library: a failure is shown as a kind, never as the error's own words.
 */
import type { IntegrationCalls, PortalIntegration } from "@library/schema";
import type { FC } from "hono/jsx";
import { When } from "./layout";
import { duration } from "./statistics";
import { INTEGRATION_FAILURE_WORDS, INTEGRATION_WORDS } from "./words";

const WHOLE = new Intl.NumberFormat("en-IE", { maximumFractionDigits: 0 });

/** How the service answers now, in a sentence. */
const State: FC<{ service: PortalIntegration }> = ({ service }) => {
  const failure = service.lastFailure ? INTEGRATION_FAILURE_WORDS[service.lastFailure] : null;
  if (service.failingSince !== null)
    return (
      <p class="now">
        <span class="chip failed">Failing</span> Every call has failed, the first{" "}
        <When at={service.failingSince} />
        {failure ? `: ${failure}.` : "."}
        {service.lastOkAt === null ? null : (
          <>
            {" "}
            The last call that succeeded was <When at={service.lastOkAt} />.
          </>
        )}
      </p>
    );
  if (service.lastOkAt === null) return <p class="now">No call has been made yet.</p>;
  return (
    <p class="now">
      The last call succeeded, <When at={service.lastOkAt} />.
      {service.lastFailedAt === null ? null : (
        <>
          {" "}
          The last one that failed was <When at={service.lastFailedAt} />
          {failure ? `: ${failure}.` : "."}
        </>
      )}
    </p>
  );
};

const Calls: FC<{ label: string; calls: IntegrationCalls }> = ({ label, calls }) => (
  <tr>
    <th scope="row">{label}</th>
    <td class="num">{WHOLE.format(calls.calls)}</td>
    <td class="num">{WHOLE.format(calls.failed)}</td>
    <td class="num">{calls.calls ? duration(calls.ms / calls.calls) : "–"}</td>
  </tr>
);

const Service: FC<{ service: PortalIntegration; error?: string }> = ({ service, error }) => {
  const words = INTEGRATION_WORDS[service.id];
  const heading = `${service.id}-name`;
  return (
    <section class="card workload" id={service.id} aria-labelledby={heading}>
      <h2 id={heading}>
        {words.name}{" "}
        {!service.ready ? (
          <span class="chip">Not set up</span>
        ) : service.on ? (
          <span class="chip ok">On</span>
        ) : (
          <span class="chip">Off</span>
        )}
      </h2>
      <p>{words.does}</p>
      {service.ready ? null : <p class="notice">{words.unready}</p>}
      <State service={service} />
      {service.quota ? (
        <p>
          Posts read today: {WHOLE.format(service.quota.used)} of{" "}
          {WHOLE.format(service.quota.limit)}, the day's limit for everyone together
          (X_DAILY_POST_LIMIT). Past it, a link is read as a web page until midnight UTC.
        </p>
      ) : null}
      <section class="table-wrap" aria-label={`Calls: ${words.name}`} tabindex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Calls</th>
              <th scope="col" class="num">
                Made
              </th>
              <th scope="col" class="num">
                Failed
              </th>
              <th scope="col" class="num">
                Average time
              </th>
            </tr>
          </thead>
          <tbody>
            <Calls label="Today" calls={service.today} />
            <Calls label="Last 7 days" calls={service.week} />
          </tbody>
        </table>
      </section>
      <form method="post" action={`/integrations/${service.id}`}>
        <p class="muted">
          {service.on ? "While it is off: " : "Off now: "}
          {words.off}
        </p>
        {error ? (
          <p class="error" role="alert">
            {error}
          </p>
        ) : null}
        <input type="hidden" name="on" value={service.on ? "0" : "1"} />
        <button type="submit">
          Turn {words.name} {service.on ? "off" : "on"}
        </button>
      </form>
    </section>
  );
};

export const IntegrationsPage: FC<{
  integrations: PortalIntegration[];
  error?: { id: string; message: string };
}> = ({ integrations, error }) => (
  <>
    <header class="head">
      <div>
        <h1>Integrations</h1>
        <p class="lede">
          The outside services the app calls, each through one door. A service that is off is not
          called: what has another way goes that way, and what has none waits until the service is
          on again. Days are UTC. The models themselves are under <a href="/models">Models</a>, and
          what they cost under <a href="/fair-use">Fair use</a> and{" "}
          <a href="/statistics">Statistics</a>.
        </p>
      </div>
    </header>
    {error && !integrations.some((service) => service.id === error.id) ? (
      <p class="error" role="alert">
        {error.message}
      </p>
    ) : null}
    {integrations.map((service) => (
      <Service service={service} {...(error?.id === service.id ? { error: error.message } : {})} />
    ))}
  </>
);
