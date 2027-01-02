/**
 * The internal API between the model test bench and the API Worker (docs/test-bench.md;
 * decisions 331 and 332). The API Worker implements it as the `BenchService` entrypoint; the bench
 * Worker reaches it through a Service Binding, so it is never on the public internet. The bench
 * holds no library data and the app holds none of the bench's runs.
 */
import type { AiCatalogueModel } from "./admin";

/** How long a bench session lasts, and how long the API knows the opening it began with. */
export const BENCH_SESSION_TTL_MS = 12 * 3_600_000;

/** The admin a sign-in ticket was made for. */
export interface BenchUser {
  userId: string;
  name: string;
}

/** What a redeemed ticket gives: the admin, and the opening `isAdmin` is asked about after. */
export interface BenchOpened extends BenchUser {
  opening: string;
}

/**
 * The app's model configuration in use: the `WORKLOADS` defaults with the admin's settings
 * over them (a `WorkloadConfig` of `@library/ai`, as JSON), and the models the admin portal offers.
 */
export interface BenchConfiguration {
  config: unknown;
  catalogue: AiCatalogueModel[];
}

/** Where a new default came from, for the change log. */
export interface BenchSource {
  runId: string;
  /** The model's score on the workload in that run, from 0 to 1. */
  score: number;
  cases: number;
  datasetVersion: string;
  /** The comparison with the model in use, in words (#1051). */
  comparison?: string;
}

export interface BenchApi {
  /** Redeems a one-time sign-in ticket made for this state. Null when it is not valid. */
  signIn(ticket: string, state: string): Promise<BenchOpened | null>;
  /**
   * Whether the account is still an admin, and this opening of the bench was not ended since, as
   * it is when the admin removes a way to sign in (decision 1494).
   */
  isAdmin(userId: string, opening?: string): Promise<boolean>;
  configuration(): Promise<BenchConfiguration>;
  /**
   * Makes a model the workload's default: writes the same `ai_settings` row the portal writes
   * (decision 179) and records the change, with the run, in `ai_settings_changes`. The setting is
   * a `WorkloadSetting` of `@library/ai`.
   */
  makeDefault(
    userId: string,
    workload: string,
    setting: unknown,
    source: BenchSource,
  ): Promise<{ ok: true } | { error: string }>;
}
