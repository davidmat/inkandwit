declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    MIGRATION_DB: D1Database;
    CARDS_MIGRATION_DB: D1Database;
    RETAKE_MIGRATION_DB: D1Database;
    LINKS_MIGRATION_DB: D1Database;
    RECALL_MIGRATION_DB: D1Database;
    STYLE_MIGRATION_DB: D1Database;
    FAIR_USE_MIGRATION_DB: D1Database;
    REPORTS_MIGRATION_DB: D1Database;
    UNUSED_MIGRATION_DB: D1Database;
    LOAD_DB: D1Database;
    LOAD: string;
    /** Set while the filled store is written anew (`scripts/store-pin.ts`). */
    PIN: string;
    STORE: string;
  }
}

/** Vite's import.meta.glob, used by tests to read the Worker's sources. */
interface ImportMeta {
  glob(
    pattern: string | string[],
    options: { query: "?raw"; import: "default"; eager: true },
  ): Record<string, string>;
}

/** Vite's raw imports, used by tests to read saved corpus pages. */
declare module "*?raw" {
  const text: string;
  export default text;
}
