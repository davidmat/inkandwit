/** The datasets, as the deploy built them into the static assets (scripts/datasets.ts). */
import type { BenchWorkload, Dataset } from "./cases";
import type { PlantedSet } from "./judge";

export type DatasetIndex = Partial<
  Record<BenchWorkload, { version: string; prompt: string; cases: number }>
>;

async function asset<T>(env: { ASSETS: Fetcher }, path: string): Promise<T> {
  const response = await env.ASSETS.fetch(new Request(`https://assets.invalid/${path}`));
  if (!response.ok) throw new Error(`the bench has no ${path} (${response.status})`);
  return (await response.json()) as T;
}

export const datasetIndex = (env: { ASSETS: Fetcher }) =>
  asset<DatasetIndex>(env, "datasets/index.json");

export const loadDataset = <W extends BenchWorkload>(env: { ASSETS: Fetcher }, workload: W) =>
  asset<Dataset<W>>(env, `datasets/${workload}.json`);

export const loadPlanted = (env: { ASSETS: Fetcher }) =>
  asset<PlantedSet>(env, "datasets/judge.json");
