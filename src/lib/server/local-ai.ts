import { LLM_WORKFLOWS } from "@/lib/llm-admin";
import { aiCatalogProvider, isLoopbackAddress, resolveCatalogModel } from "./ai-catalog";
import { callDirectModel, type DirectConnection } from "./direct-provider";
import { LlmCallFailure } from "./llm-routing";
import { decryptSecret, encryptSecret, maskSecret } from "./secret-crypto";
import { createSupabaseAdmin } from "./supabase-admin";

/**
 * Your own AI provider, for the desktop app (Phase 4f-ii). The hosted service
 * kept provider keys in a broker; on the desktop the user enters a provider,
 * model and key in Settings. One connection and one model serve every AI
 * feature. Providers come from a bundled copy of the models.dev catalog
 * (ai-catalog.ts), or "compatible" for any other OpenAI-compatible address.
 * The connection, model and routes are ordinary rows in the llm_*
 * tables, so routing works unchanged. The key is stored encrypted with the
 * master key, and loaded into ALBARQUE_DIRECT_CONNECTIONS for the provider
 * adapters, which already read it.
 */
export const LOCAL_AI_RUNTIME_REF = "local-ai";

/** A catalog provider id, such as "openai" or "opencode-go", or "compatible" for an address the user enters. */
export type LocalAiProvider = string;
export type LocalAiInput = { provider: LocalAiProvider; baseUrl?: string; apiKey?: string; model: string };
type Protocol = NonNullable<DirectConnection["protocol"]>;
type StoredConfig = { provider: LocalAiProvider; baseUrl: string; apiKey: string; model: string; protocol: Protocol };
export type LocalAiStatus =
  | { configured: false }
  | {
    configured: true; provider: LocalAiProvider; providerName: string | null; baseUrl: string; model: string;
    /** From the catalog: false when the model can't call tools, null when the catalog doesn't list it. */
    toolCall: boolean | null;
    keyHint: string | null; health: string; checkedAt: string | null; errorCode: string | null;
  };

// Local servers such as Ollama and LM Studio need no key; the adapters still send one.
const NO_KEY = "none";

export type LocalAiErrorCode =
  | "not_desktop" | "invalid_provider" | "invalid_model" | "invalid_address" | "key_required"
  | "authentication_failed" | "insufficient_balance" | "rate_limited" | "unreachable" | "invalid_output" | "not_configured";
export class LocalAiError extends Error {
  constructor(readonly code: LocalAiErrorCode) {
    super(code);
    this.name = "LocalAiError";
  }
}

type DB = ReturnType<typeof createSupabaseAdmin>;
type ConnectionRow = { id: string; provider: string; applied_version: number; health: string; checked_at: string | null; error_code: string | null };

function requireDesktop() {
  if (process.env.ALBARQUE_DESKTOP !== "1") throw new LocalAiError("not_desktop");
}

async function checked<T>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T> {
  const { data, error } = await query;
  if (error) throw new Error("LOCAL_AI_STORE_UNAVAILABLE");
  return data as T;
}

/** Validates the form and fills in the provider's address and protocol. */
export function localAiConfig(input: LocalAiInput, previous?: StoredConfig): StoredConfig {
  if (!input || typeof input.provider !== "string") throw new LocalAiError("invalid_provider");
  const catalogProvider = input.provider === "compatible" ? undefined : aiCatalogProvider(input.provider);
  if (input.provider !== "compatible" && !catalogProvider) throw new LocalAiError("invalid_provider");
  const model = typeof input.model === "string" ? input.model.trim() : "";
  if (!/^[\w.:/@~-]{1,120}$/.test(model)) throw new LocalAiError("invalid_model");
  let address: string, protocol: Protocol;
  if (catalogProvider) {
    // A gateway may serve a model at another address and in another format (OpenCode Go does).
    ({ baseUrl: address, protocol } = resolveCatalogModel(catalogProvider, model));
  } else {
    address = String(input.baseUrl ?? "").trim();
    protocol = "openai";
  }
  const baseUrl = checkedAddress(address);
  const typed = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  if (typed.length > 4096 || /[\r\n]/.test(typed)) throw new LocalAiError("key_required");
  // A blank key keeps the saved one for the same provider; for an entered address, only while it is unchanged.
  const kept = previous && previous.provider === input.provider && (catalogProvider || previous.baseUrl === baseUrl) ? previous.apiKey : "";
  const apiKey = typed || kept || (isLoopbackAddress(baseUrl) ? NO_KEY : "");
  if (!apiKey) throw new LocalAiError("key_required");
  return { provider: input.provider, baseUrl, apiKey, model, protocol };
}

/** Plain HTTP only to this computer: a key sent over HTTP elsewhere could be read on the way. */
function checkedAddress(address: string) {
  let url: URL;
  try { url = new URL(address); } catch { throw new LocalAiError("invalid_address"); }
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackAddress(url.toString()))) || url.username || url.password || url.search || url.hash) throw new LocalAiError("invalid_address");
  return url.toString().replace(/\/$/, "");
}

function connectionOf(config: StoredConfig): DirectConnection {
  return { baseUrl: config.baseUrl, apiKey: config.apiKey, protocol: config.protocol };
}

/** One short request, so a wrong key or model is caught before any feature uses it. */
export async function testLocalAiConfig(config: StoredConfig, call: typeof callDirectModel = callDirectModel) {
  try {
    const result = await call({
      connection: connectionOf(config),
      model: config.model,
      messages: [
        { role: "system", content: "You are checking a connection. Reply with the JSON object {\"ok\": true} and nothing else." },
        { role: "user", content: "Check." },
      ],
      signal: AbortSignal.timeout(45_000),
    });
    if (!result.text.trim() && !result.toolCalls.length) throw new LocalAiError("invalid_output");
  } catch (error) {
    if (error instanceof LocalAiError) throw error;
    const code = error instanceof LlmCallFailure ? error.code : "unreachable";
    throw new LocalAiError(
      code === "authentication_failed" || code === "insufficient_balance" || code === "rate_limited" || code === "invalid_output" ? code : "unreachable",
    );
  }
}

async function readStored(db: DB): Promise<{ connection: ConnectionRow; config: StoredConfig } | null> {
  const connection = await checked<ConnectionRow | null>(
    db.from("llm_connections").select("id,provider,applied_version,health,checked_at,error_code")
      .eq("runtime_ref", LOCAL_AI_RUNTIME_REF).is("deleted_at", null).maybeSingle(),
  );
  if (!connection) return null;
  const row = await checked<{ encrypted_config: string } | null>(
    db.from("local_ai_credentials").select("encrypted_config").eq("connection_id", connection.id).maybeSingle(),
  );
  if (!row) return null;
  try {
    return { connection, config: JSON.parse(decryptSecret(row.encrypted_config)) as StoredConfig };
  } catch {
    // Saved under a master key that is gone (see desktop/keys.mjs): the user enters it again.
    return null;
  }
}

/** Makes the provider adapters see the saved connection (or none). */
function applyEnvironment(config: StoredConfig | null) {
  if (config) process.env.ALBARQUE_DIRECT_CONNECTIONS = JSON.stringify({ [LOCAL_AI_RUNTIME_REF]: connectionOf(config) });
  else delete process.env.ALBARQUE_DIRECT_CONNECTIONS;
}

/** The saved provider's connection and model, for features that call it directly (web search). */
export async function localAiTarget(db: DB = createSupabaseAdmin()): Promise<{ provider: LocalAiProvider; connection: DirectConnection; model: string } | null> {
  const stored = await readStored(db);
  return stored ? { provider: stored.config.provider, connection: connectionOf(stored.config), model: stored.config.model } : null;
}

/** At server start: load the saved provider, if any. */
export async function loadLocalAiProvider(db: DB = createSupabaseAdmin()) {
  requireDesktop();
  const stored = await readStored(db);
  applyEnvironment(stored?.config ?? null);
  return Boolean(stored);
}

/**
 * Tests the provider and, if it answers, makes it the model for every AI
 * feature. Nothing changes when the test fails.
 */
export async function saveLocalAiProvider(input: LocalAiInput, db: DB = createSupabaseAdmin(), test = testLocalAiConfig): Promise<LocalAiStatus> {
  requireDesktop();
  const stored = await readStored(db);
  const config = localAiConfig(input, stored?.config);
  await test(config);

  const now = new Date().toISOString();
  const version = (stored?.connection.applied_version ?? 0) + 1;
  const values = {
    name: "Your AI provider",
    provider: config.provider === "compatible" ? "openai-compatible" : config.provider,
    account_scope: "local",
    enabled: true,
    desired_version: version,
    applied_version: version,
    health: "working",
    checked_at: now,
    last_success_at: now,
    error_code: null,
    retry_after: null,
    credential_ready: true,
    // Chat, triage and background work may run at the same time.
    max_concurrency: 4,
    updated_at: now,
  };
  const existing = await checked<{ id: string } | null>(
    db.from("llm_connections").select("id").eq("runtime_ref", LOCAL_AI_RUNTIME_REF).is("deleted_at", null).maybeSingle(),
  );
  const connection = existing
    ? await checked<{ id: string }>(db.from("llm_connections").update(values).eq("id", existing.id).select("id").single())
    : await checked<{ id: string }>(db.from("llm_connections").insert({ ...values, runtime_ref: LOCAL_AI_RUNTIME_REF }).select("id").single());

  // Earlier models stay as rows, disabled: usage history refers to them.
  await checked(db.from("llm_models").update({ enabled: false }).eq("connection_id", connection.id).neq("model_key", config.model));
  const model = await checked<{ id: string }>(
    db.from("llm_models").upsert({
      connection_id: connection.id, model_key: config.model, name: config.model,
      // Every feature asks for JSON, most for tools, and attached pictures for
      // images. This is the only model, so a request goes to it even if it can't
      // do one of these, and the failure shows in the connection status.
      capabilities: ["json", "tools", "image"], verified_at: now, verified_version: version, enabled: true,
    }, { onConflict: "connection_id,model_key" }).select("id").single(),
  );
  const routes = await checked<Array<{ workflow: string; version: number }>>(db.from("llm_workflow_routes").select("workflow,version"));
  const versions = new Map((routes ?? []).map((route) => [route.workflow, route.version]));
  await checked(db.from("llm_workflow_routes").upsert(
    LLM_WORKFLOWS.map((workflow) => ({ workflow, model_ids: [model.id], version: (versions.get(workflow) ?? 0) + 1, updated_at: now })),
    { onConflict: "workflow" },
  ));
  await checked(db.from("local_ai_credentials").upsert(
    { connection_id: connection.id, encrypted_config: encryptSecret(JSON.stringify(config)), updated_at: now },
    { onConflict: "connection_id" },
  ));
  applyEnvironment(config);
  return readLocalAiStatus(db);
}

/** Forgets the key and turns AI off. */
export async function removeLocalAiProvider(db: DB = createSupabaseAdmin()) {
  requireDesktop();
  const existing = await checked<{ id: string } | null>(
    db.from("llm_connections").select("id").eq("runtime_ref", LOCAL_AI_RUNTIME_REF).is("deleted_at", null).maybeSingle(),
  );
  if (existing) {
    await checked(db.from("local_ai_credentials").delete().eq("connection_id", existing.id));
    await checked(db.from("llm_models").update({ enabled: false }).eq("connection_id", existing.id));
    // A deleted connection keeps its usage history; the runtime_ref is freed for a new one.
    await checked(db.from("llm_connections").update({ enabled: false, deleted_at: new Date().toISOString(), runtime_ref: `removed:${existing.id}` }).eq("id", existing.id));
  }
  applyEnvironment(null);
}

export async function readLocalAiStatus(db: DB = createSupabaseAdmin()): Promise<LocalAiStatus> {
  requireDesktop();
  const stored = await readStored(db);
  if (!stored) return { configured: false };
  const { config, connection } = stored;
  const catalogProvider = config.provider === "compatible" ? undefined : aiCatalogProvider(config.provider);
  return {
    configured: true,
    provider: config.provider,
    providerName: catalogProvider?.name ?? null,
    baseUrl: config.baseUrl,
    model: config.model,
    toolCall: catalogProvider ? resolveCatalogModel(catalogProvider, config.model).toolCall : null,
    keyHint: config.apiKey === NO_KEY ? null : maskSecret(config.apiKey),
    health: connection.health,
    checkedAt: connection.checked_at,
    errorCode: connection.error_code,
  };
}

/**
 * The hosted service refreshed connection health through its gateway. Here the
 * real calls keep it current, and this only keeps a quiet connection from
 * going stale. A rejected key or an empty balance stays as it is until the
 * user saves the provider again.
 */
export async function refreshLocalAiHealth(db: DB = createSupabaseAdmin()) {
  await checked(db.from("llm_connections").update({ checked_at: new Date().toISOString() })
    .eq("runtime_ref", LOCAL_AI_RUNTIME_REF).is("deleted_at", null)
    .not("health", "in", "(authentication_failed,insufficient_balance)"));
  return { checked: true };
}
