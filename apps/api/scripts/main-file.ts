/**
 * Holds the API Worker's main file to a size (decision 1603), after `wrangler deploy --dry-run` has
 * written it. Cloudflare reads that file whole before it takes a version, and refuses a Worker
 * that is slow to start (error 10021): with 12.0 MiB it now and then did.
 *
 *   node scripts/main-file.ts
 */
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** It was 6.3 MiB on 2 January 2027. */
const MOST_MIB = 7.5;

const file = join(dirname(dirname(fileURLToPath(import.meta.url))), "dist", "index.js");
const mib = statSync(file).size / 1024 ** 2;
console.log(`The Worker's main file is ${mib.toFixed(1)} MiB, of ${MOST_MIB} at most.`);
if (mib > MOST_MIB) {
  console.error(
    'That is too much for it to start in time. See what was added with `wrangler deploy --dry-run --metafile`, and keep a large package that only some requests need apart (scripts/apart.ts, docs/architecture.md, "The API\'s main file").',
  );
  process.exit(1);
}
