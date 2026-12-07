// @ts-check
/**
 * Rebuilds src/lib/server/ai-catalog.json, the AI provider list in the
 * desktop app's settings, from models.dev (MIT licence, (c) 2025 models.dev).
 *
 * The conversion lives in src/lib/server/ai-catalog-build.mjs, which the
 * running app also uses to refresh the list from models.dev once a day.
 *
 *   npm run ai-catalog:update            fetch from models.dev
 *   npm run ai-catalog:update -- file    read a saved api.json instead
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildCatalog } from "../src/lib/server/ai-catalog-build.mjs";

export { buildCatalog, priceOf } from "../src/lib/server/ai-catalog-build.mjs";

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/lib/server/ai-catalog.json");

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2];
  const source = file
    ? JSON.parse(await readFile(file, "utf8"))
    : await (await fetch("https://models.dev/api.json", { signal: AbortSignal.timeout(60_000) })).json();
  const catalog = buildCatalog(source);
  await writeFile(OUT, JSON.stringify(catalog) + "\n");
  const models = catalog.providers.reduce((sum, p) => sum + p.models.length, 0);
  console.log(`ai-catalog: ${catalog.providers.length} providers, ${models} models -> ${path.relative(process.cwd(), OUT)}`);
}
