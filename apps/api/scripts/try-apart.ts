/**
 * Runs the packages the API keeps apart from its main file (decision 1603) in a local Worker that
 * Wrangler bundles with the API's own settings, and fails when one does not load or answer (#1233).
 * It calls nothing outside.
 *
 *   node scripts/try-apart.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createTestHarness, experimental_readRawConfig } from "wrangler";

const api = dirname(dirname(fileURLToPath(import.meta.url)));
process.chdir(api);

/** One model of each provider whose package is kept apart, as the portal offers them. */
const offered = [
  ...readFileSync("config/models.json", "utf8").matchAll(/"((?:anthropic|google|@cf)\/[^"]+)"/g),
].map(([, name]) => name as string);
const first = (start: string) => {
  const name = offered.find((model) => model.startsWith(start));
  assert(name, `config/models.json offers no model of ${start}`);
  return name;
};
const models = [first("anthropic/claude"), first("google/gemini-3"), first("@cf/mistralai/")];

const { rawConfig } = experimental_readRawConfig({ config: "wrangler.jsonc" });
const { compatibility_date, compatibility_flags, build, base_dir, rules, alias } = rawConfig;
const server = createTestHarness({
  workers: [
    {
      config: {
        name: "apart",
        main: "test/apart/worker.ts",
        compatibility_date,
        compatibility_flags,
        build,
        base_dir,
        find_additional_modules: rawConfig.find_additional_modules,
        rules,
        alias,
      },
    },
  ],
});
try {
  await server.listen();
  const response = await server.fetch("/", { method: "POST", body: JSON.stringify(models) });
  const text = await response.text();
  assert.equal(response.status, 200, text);
  assert.deepEqual(JSON.parse(text), {
    challenge: 43,
    refused: "Credential ID was not base64url-encoded",
    pdf: 2,
    title: true,
    models: Object.fromEntries(models.map((model) => [model, "Hello"])),
  });
  console.log("Passkeys, a PDF and the model providers' packages answer from the built bundle.");
} finally {
  await server.close();
}
