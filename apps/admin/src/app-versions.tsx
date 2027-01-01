/**
 * The iPhone app page (decisions 1391 and 1392): which versions of the app members use, and the
 * oldest one the API still serves.
 */
import { APP_FIGURES, type PortalAppVersions } from "@library/schema";
import type { FC } from "hono/jsx";
import type { Typed } from "./route";
import { Sure } from "./sure";

const DAY = new Intl.DateTimeFormat("en-IE", { dateStyle: "medium", timeZone: "UTC" });

/** A version as the pages say it. */
export const versionName = (version: string) => {
  if (version === APP_FIGURES.unnamed) return "Before versions were told";
  return version === APP_FIGURES.other ? "Other versions" : version;
};

export const AppVersionsPage: FC<{
  app: PortalAppVersions;
  error?: string;
  /** What was typed and refused. */
  typed?: Typed;
}> = ({ app, error, typed }) => (
  <>
    <header class="head">
      <div>
        <h1>iPhone app</h1>
        <p class="lede">
          {app.oldest
            ? `Versions before ${app.oldest} are told to update. Their members can still read what is on their iPhone.`
            : "Every version of the app is served."}
        </p>
      </div>
    </header>
    <h2>Versions used in the last 30 days</h2>
    {app.versions.length === 0 ? (
      <p class="muted">None was counted.</p>
    ) : (
      <section class="table-wrap" aria-label="Versions" tabindex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Version</th>
              <th scope="col">Last used</th>
              <th scope="col" class="num">
                Most members on one day
              </th>
            </tr>
          </thead>
          <tbody>
            {app.versions.map(({ version, lastDay, most }) => (
              <tr>
                <th scope="row">{versionName(version)}</th>
                <td>{DAY.format(lastDay)}</td>
                <td class="num">{most}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    )}
    <form method="post" action="/iphone-app">
      <fieldset>
        <legend>Oldest version served</legend>
        <p>
          An older app shows a page that asks for an update, and does nothing else with the library
          until then. Nothing its member changed is lost: it is sent after the update. Make sure the
          newer version is in the App Store first. An app from before versions were told is always
          served. It takes up to half a minute to work everywhere.
        </p>
        {error ? (
          <p class="error" role="alert">
            {error}
          </p>
        ) : null}
        <label>
          Version, such as 1.2, or 1.2 (34) for one build. None newer than the newest in use.
          <input
            type="text"
            name="oldest"
            maxlength={30}
            required
            value={typed?.oldest ?? app.oldest ?? ""}
          />
        </label>
        <Sure>Stop serving every version before it: whoever has one must update to go on</Sure>
        <button type="submit">Save</button>
      </fieldset>
    </form>
    {app.oldest ? (
      <form method="post" action="/iphone-app">
        <input type="hidden" name="oldest" value="" />
        <button type="submit">Serve every version again</button>
      </form>
    ) : null}
  </>
);
