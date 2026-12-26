declare namespace Cloudflare {
  interface Env {
    KEEPER_MIGRATIONS: import("cloudflare:test").D1Migration[];
    LIBRARY_MIGRATIONS: import("cloudflare:test").D1Migration[];
    STORES: D1Database;
  }
}

declare module "*?raw" {
  const text: string;
  export default text;
}
