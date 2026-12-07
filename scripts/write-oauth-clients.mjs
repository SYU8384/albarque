#!/usr/bin/env node
// @ts-check
/**
 * Writes Albarque's OAuth app registrations from the environment into
 * desktop/oauth-clients.json before a release is packaged, so the installers
 * carry them and the source doesn't. Values that aren't set leave the file's
 * own in place. Prints which providers are set up, never the values.
 *
 *   node scripts/write-oauth-clients.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * @param {{ google?: { clientId?: string, clientSecret?: string }, microsoft?: { clientId?: string } }} clients
 * @param {Record<string, string | undefined>} env
 */
export function fillClients(clients, env) {
  const pick = (/** @type {string} */ name, /** @type {string | undefined} */ current) => env[name]?.trim() || current?.trim() || "";
  const google = {
    clientId: pick("GOOGLE_CLIENT_ID", clients.google?.clientId),
    clientSecret: pick("GOOGLE_CLIENT_SECRET", clients.google?.clientSecret)
  };
  // Google needs both, so one alone is a mistake that would ship a broken sign-in.
  if (Boolean(google.clientId) !== Boolean(google.clientSecret)) {
    throw new Error("Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither.");
  }
  return { ...clients, google, microsoft: { clientId: pick("MICROSOFT_CLIENT_ID", clients.microsoft?.clientId) } };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const file = new URL("../desktop/oauth-clients.json", import.meta.url);
  const clients = fillClients(JSON.parse(await readFile(file, "utf8")), process.env);
  await writeFile(file, JSON.stringify(clients, null, 2) + "\n");
  for (const [provider, set] of [["Google", clients.google.clientId], ["Microsoft", clients.microsoft.clientId]]) {
    // "::warning::" shows on the GitHub Actions run page.
    console.log(set ? `${provider} sign-in is set up.` : `::warning::No ${provider} client: this build can't sign in to ${provider} mail.`);
  }
}
