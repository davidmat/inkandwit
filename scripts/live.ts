/**
 * Which commit each Worker of an environment runs, as Cloudflare says it: every deploy gives the
 * version it makes its commit as a tag (decision 1531). A version made before that carries it in its
 * `COMMIT` variable, which the web app and the landing page do not have.
 */
import type { Api } from "./provision.ts";

/**
 * Every Worker, in the order of a rollback: what calls another goes back before what it calls
 * (decisions 183, 762, 1012 and 1079), and the landing page, which depends on nothing, last.
 */
export const WORKERS = [
  "admin",
  "web",
  "mcp",
  "bench",
  "api",
  "feeds",
  "shared",
  "keeper",
  "site",
] as const;
export type Worker = (typeof WORKERS)[number];

export type Environment = "staging" | "production";
export const isEnvironment = (word: string | undefined): word is Environment =>
  word === "staging" || word === "production";

export const scriptOf = (worker: Worker, environment: Environment) =>
  `/workers/scripts/library-${worker}-${environment}`;

export type Version = {
  id: string;
  annotations?: Record<string, string>;
  resources?: { bindings?: { type: string; name: string; text?: string }[] };
};
type Deployment = {
  annotations?: Record<string, string>;
  versions: { version_id: string; percentage: number }[];
};

export type Live = {
  version: string;
  /** Null when the version does not say. */
  commit: string | null;
  /** What was written on the deployment that put it there. */
  message: string;
};

export const tagOf = (version: Version) => version.annotations?.["workers/tag"] ?? null;

/** What one Worker runs now, or null when it was never deployed. */
export async function live(
  api: Api,
  worker: Worker,
  environment: Environment,
): Promise<Live | null> {
  const script = scriptOf(worker, environment);
  const listed = await api("GET", `${script}/deployments`);
  if (listed.status === 404) return null;
  // The newest comes first.
  const [now] = (listed.result as { deployments: Deployment[] }).deployments;
  const id = now?.versions.toSorted((a, b) => b.percentage - a.percentage)[0]?.version_id;
  if (!id) return null;
  const version = (await api("GET", `${script}/versions/${id}`)).result as Version;
  const variable = version.resources?.bindings?.find(
    ({ type, name }) => type === "plain_text" && name === "COMMIT",
  );
  return {
    version: id,
    commit: tagOf(version) ?? variable?.text ?? null,
    message: now.annotations?.["workers/message"] ?? "",
  };
}
