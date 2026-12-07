import { httpFailure, diagnosedFailure } from "./failure";
import type { Protocol, ResolvedConnection } from "./adapters";

type Env = Record<string, string | undefined>;
/** The runtime_ref of the provider saved in the desktop app's Settings (local-ai.ts). */
export const LOCAL_AI_RUNTIME_REF = "local-ai";
const PROTOCOLS: Protocol[] = ["openai", "anthropic", "openai-responses"];

/** This computer: plain HTTP is allowed only here, and a model served here costs nothing. */
export function isLoopbackAddress(address: string) {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(address).hostname);
  } catch {
    return false;
  }
}

/** HTTPS, or plain HTTP to this computer: a key sent over HTTP elsewhere could be read on the way. */
export function acceptableAddress(address: string) {
  let url: URL;
  try { url = new URL(address); } catch { return undefined; }
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackAddress(url.toString()))) || url.username || url.password || url.search || url.hash) return undefined;
  return url.toString().replace(/\/$/, "");
}

/** A connection given in configuration (ALBARQUE_DIRECT_CONNECTIONS), checked the way every connection is. */
export function configuredConnection(value: unknown): ResolvedConnection {
  const entry = value as Partial<ResolvedConnection> | null | undefined;
  if (!entry || typeof entry.apiKey !== "string" || !entry.apiKey.trim() || typeof entry.baseUrl !== "string") throw new Error("DIRECT_CONNECTION_SETUP_REQUIRED");
  const baseUrl = acceptableAddress(entry.baseUrl);
  if (!baseUrl) throw new Error("DIRECT_CONNECTION_CONFIGURATION_INVALID");
  if (entry.protocol !== undefined && !PROTOCOLS.includes(entry.protocol)) throw new Error("DIRECT_CONNECTION_CONFIGURATION_INVALID");
  return { ...entry, baseUrl, apiKey: entry.apiKey, protocol: entry.protocol ?? "openai" } as ResolvedConnection;
}

/** The connections an operator configured for a server, keyed by runtime_ref. */
export function configuredConnections(env: Env): Record<string, unknown> {
  let settings: unknown;
  try { settings = JSON.parse(env.ALBARQUE_DIRECT_CONNECTIONS?.trim() || "{}"); } catch { throw new Error("DIRECT_CONNECTION_CONFIGURATION_INVALID"); }
  return settings && typeof settings === "object" && !Array.isArray(settings) ? settings as Record<string, unknown> : {};
}

/** Whether the hosted broker resolves connections (ALBARQUE_RUNTIME_URL and its token). */
export function brokerConfigured(env: Env) {
  return Boolean(env.ALBARQUE_RUNTIME_URL?.trim() && env.ALBARQUE_RUNTIME_TOKEN?.trim());
}

/**
 * Where and how to reach a routed connection: through the hosted broker when
 * one is configured, otherwise from the server's configuration or, in the
 * desktop app, from the provider saved in Settings.
 */
export async function resolveConnection(runtimeRef: string, version: number, model: string, env: Env = process.env, fetcher: typeof fetch = fetch): Promise<ResolvedConnection> {
  try {
    const base = env.ALBARQUE_RUNTIME_URL?.trim().replace(/\/$/, ""), token = env.ALBARQUE_RUNTIME_TOKEN?.trim();
    if (!base && !token) {
      const configured = configuredConnections(env)[runtimeRef];
      if (configured === undefined && runtimeRef === LOCAL_AI_RUNTIME_REF && env.ALBARQUE_DESKTOP === "1") {
        const { localAiTarget } = await import("../local-ai");
        return configuredConnection((await localAiTarget())?.connection);
      }
      return configuredConnection(configured);
    }
    if (!base || !token || !acceptableAddress(base)) throw new Error("DIRECT_CONNECTION_CONFIGURATION_INVALID");
    if (!Number.isInteger(version) || version < 1 || !/^[a-zA-Z0-9-]+$/.test(runtimeRef)) throw new Error("DIRECT_CONNECTION_CONFIGURATION_INVALID");
    const response = await fetcher(base + "/api/connections/resolve", { method: "POST", headers: { Authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ runtimeRef, version, model, responses: true }), signal: AbortSignal.timeout(10000), cache: "no-store", redirect: "error" });
    if (!response.ok) throw httpFailure(response, "connection_resolution");
    const result = await response.json();
    if (result.version !== version || !PROTOCOLS.includes(result.protocol)) throw new Error("DIRECT_CONNECTION_CONFIGURATION_INVALID");
    return { baseUrl: base + "/connections/" + runtimeRef + "/v" + version, apiKey: token, authorization: "Bearer " + token, protocol: result.protocol };
  } catch (error) {
    // Nothing reached a model, so routing may try another connection without touching this one's health.
    throw diagnosedFailure(error, "connection_resolution", true);
  }
}
