import { LLM_WORKFLOWS, type LlmWorkflow } from "@/lib/llm-admin";
import { groupOperations, LLM_WORKFLOW_GROUPS } from "@/lib/llm-workflow-groups";
import { aiCatalogProvider, isLoopbackAddress, resolveCatalogModel } from "./ai-catalog";
import { trainingPolicy } from "./ai-recommendations";
import { callConnection, LlmCallFailure, type ModelProtocol } from "./model-call";
import { LOCAL_AI_RUNTIME_REF } from "./model-call/connection";
import { decryptSecret, encryptSecret, maskSecret } from "./secret-crypto";
import { createSupabaseAdmin } from "./supabase-admin";

/**
 * Your own AI provider, for the desktop app (Phase 4f-ii). The hosted service
 * kept provider keys in a broker; on the desktop the user enters a provider,
 * model and key in Settings. One connection serves every AI feature, with one
 * main model; under Advanced, some tasks may use another model of the same
 * provider (TASK_MODEL_GROUPS). Providers come from a bundled copy of the models.dev catalog
 * (ai-catalog.ts), or "compatible" for any other OpenAI-compatible address.
 * The connection, model and routes are ordinary rows in the llm_*
 * tables, so routing works unchanged. The key is stored encrypted with the
 * master key; the model call module reads it from here for each call
 * (model-call/connection.ts), and AI readiness reads the connection row.
 */
export { LOCAL_AI_RUNTIME_REF };

/** A catalog provider id, such as "openai" or "opencode-go", or "compatible" for an address the user enters. */
export type LocalAiProvider = string;
/**
 * The tasks, as workflow groups (llm-workflow-groups.ts), that may use their
 * own model. Every other workflow uses the main model.
 */
export const TASK_MODEL_GROUPS = ["manager", "email_assistance", "inbox", "work"] as const;
export type TaskModelGroup = (typeof TASK_MODEL_GROUPS)[number];
export type TaskModels = Partial<Record<TaskModelGroup, string>>;
export type LocalAiInput = { provider: LocalAiProvider; baseUrl?: string; apiKey?: string; model: string; taskModels?: Record<string, unknown>; noTrainingConfirmed?: boolean };
type Protocol = ModelProtocol;
type StoredConfig = { provider: LocalAiProvider; baseUrl: string; apiKey: string; model: string; protocol: Protocol; taskModels?: TaskModels; noTrainingConfirmed?: boolean };
export type LocalAiStatus =
  | { configured: false }
  | {
    configured: true; provider: LocalAiProvider; providerName: string | null; baseUrl: string; model: string; taskModels: TaskModels;
    /** From the catalog: false when the model can't call tools, null when the catalog doesn't list it. */
    toolCall: boolean | null;
    noTrainingConfirmed?: boolean; keyHint: string | null; health: string; checkedAt: string | null; errorCode: string | null;
  };

// Local servers such as Ollama and LM Studio need no key; the adapters still send one.
const NO_KEY = "none";

export type LocalAiErrorCode =
  | "not_desktop" | "invalid_provider" | "invalid_model" | "invalid_address" | "key_required"
  | "authentication_failed" | "insufficient_balance" | "rate_limited" | "unreachable" | "invalid_output" | "not_configured"
  | "task_model_address" | "privacy_confirmation"
  // What the connection check found, so the message says what went wrong:
  | "request_refused" | "no_answer" | "thinking_limit" | "unreadable_reply";
export class LocalAiError extends Error {
  /**
   * `task`: the task whose own model failed, when it was not the main model.
   * `detail`: the provider's own words (LlmCallFailure.providerMessage), and
   * `httpStatus` its HTTP status, shown with the message in Settings.
   */
  constructor(readonly code: LocalAiErrorCode, readonly task?: TaskModelGroup, readonly detail?: { message?: string; httpStatus?: number }) {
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
  if (!MODEL_NAME.test(model)) throw new LocalAiError("invalid_model");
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
  const kept = previous && previous.provider === input.provider && (new URL(previous.baseUrl).origin === new URL(baseUrl).origin && (catalogProvider || previous.baseUrl === baseUrl)) ? previous.apiKey : "";
  const apiKey = typed || kept || (isLoopbackAddress(baseUrl) ? NO_KEY : "");
  if (!apiKey) throw new LocalAiError("key_required");
  // A task's own model goes over the same connection, so it must live at the same address, in the same format.
  const taskModels: TaskModels = {};
  for (const task of TASK_MODEL_GROUPS) {
    const raw = input.taskModels?.[task];
    const own = typeof raw === "string" ? raw.trim() : "";
    if (!own || own === model) continue;
    if (!MODEL_NAME.test(own)) throw new LocalAiError("invalid_model", task);
    if (catalogProvider) {
      const resolved = resolveCatalogModel(catalogProvider, own);
      if (checkedAddress(resolved.baseUrl) !== baseUrl || resolved.protocol !== protocol) throw new LocalAiError("task_model_address", task);
    }
    taskModels[task] = own;
  }
  return { provider: input.provider, baseUrl, apiKey, model, protocol, ...(Object.keys(taskModels).length ? { taskModels } : {}) };
}

const MODEL_NAME = /^[\w.:/@~-]{1,120}$/;

/** The model each workflow uses: its task's own model, or the main one. */
export function workflowModel(config: Pick<StoredConfig, "model" | "taskModels">, workflow: LlmWorkflow): string {
  const group = LLM_WORKFLOW_GROUPS.find((entry) => (TASK_MODEL_GROUPS as readonly string[]).includes(entry.id) && groupOperations(entry).includes(workflow));
  return (group && config.taskModels?.[group.id as TaskModelGroup]) || config.model;
}

/** Plain HTTP only to this computer: a key sent over HTTP elsewhere could be read on the way. */
function checkedAddress(address: string) {
  let url: URL;
  try { url = new URL(address); } catch { throw new LocalAiError("invalid_address"); }
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackAddress(url.toString()))) || url.username || url.password || url.search || url.hash) throw new LocalAiError("invalid_address");
  return url.toString().replace(/\/$/, "");
}

function connectionOf(config: StoredConfig): { baseUrl: string; apiKey: string; protocol: ModelProtocol } {
  return { baseUrl: config.baseUrl, apiKey: config.apiKey, protocol: config.protocol };
}

/**
 * Room for the check's answer. A reasoning model served through a gateway may
 * think before it answers, and with no limit the gateway's own default applies,
 * which can be too small to leave room for the answer.
 */
const CHECK_OUTPUT_TOKENS = 4096;

/** One short request, so a wrong key or model is caught before any feature uses it. */
export async function testLocalAiConfig(config: StoredConfig, call: typeof callConnection = callConnection) {
  let reply: Awaited<ReturnType<typeof callConnection>>;
  try {
    reply = await call(connectionOf(config), config.model, { messages: [
      { role: "system", content: "You are checking a connection. Reply with the JSON object {\"ok\": true} and nothing else." },
      { role: "user", content: "Check." },
    ] }, { maxOutputTokens: CHECK_OUTPUT_TOKENS });
  } catch (error) {
    throw checkFailure(error);
  }
  if (reply.text.trim() || reply.toolCalls.length) return;
  // The model ran but gave no answer. Say whether it was cut off, or only thought.
  const thought = Boolean(reply.assistantMessage.reasoning_content) || (reply.usage?.reasoningTokens ?? 0) > 0;
  if (reply.stopReason === "truncated") throw new LocalAiError(thought ? "thinking_limit" : "no_answer");
  throw new LocalAiError("no_answer");
}

function checkFailure(error: unknown): LocalAiError {
  if (error instanceof LocalAiError) return error;
  if (!(error instanceof LlmCallFailure)) return new LocalAiError("unreachable");
  const httpStatus = error.diagnostic?.httpStatus;
  const detail = error.providerMessage || httpStatus ? { ...(error.providerMessage ? { message: error.providerMessage } : {}), ...(httpStatus ? { httpStatus } : {}) } : undefined;
  switch (error.code) {
  case "authentication_failed": case "insufficient_balance": case "rate_limited":
    return new LocalAiError(error.code, undefined, detail);
  case "invalid_output":
    // A 4xx other than a key, balance or rate problem: the provider refused this request.
    if (httpStatus) return new LocalAiError("request_refused", undefined, detail);
    return new LocalAiError("unreadable_reply", undefined, detail);
  default:
    return new LocalAiError("unreachable", undefined, detail);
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

/**
 * Mail goes to a hosted provider only when its API terms say it doesn't train
 * on API data by default (trainingPolicy, from website/ai-recommendations.json)
 * or the user confirmed they checked their provider and account. Google's
 * Limited Use rules forbid passing Gmail data on to train AI models.
 * A model on this computer needs neither.
 */
function noTrainingByTerms(config: Pick<StoredConfig, "provider">) {
  return config.provider !== "compatible" && trainingPolicy(config.provider).policy === "none";
}

function trainingCleared(config: StoredConfig) {
  return isLoopbackAddress(config.baseUrl) || noTrainingByTerms(config) || config.noTrainingConfirmed === true;
}

/** The saved provider's connection and model, for features that call it directly (web search). */
export async function localAiTarget(db: DB = createSupabaseAdmin()): Promise<{ provider: LocalAiProvider; connection: ReturnType<typeof connectionOf>; model: string; connectionId: string; catalogProvider: string } | null> {
  const stored = await readStored(db);
  if (stored && !trainingCleared(stored.config)) return null;
  return stored ? { provider: stored.config.provider, connection: connectionOf(stored.config), model: stored.config.model,
    connectionId: stored.connection.id, catalogProvider: stored.connection.provider } : null;
}

/**
 * Tests the provider and, if it answers, makes it the model for every AI
 * feature. Nothing changes when the test fails.
 */
export async function saveLocalAiProvider(input: LocalAiInput, db: DB = createSupabaseAdmin(), test = testLocalAiConfig): Promise<LocalAiStatus> {
  requireDesktop();
  const stored = await readStored(db);
  const config = localAiConfig(input, stored?.config);
  if (!isLoopbackAddress(config.baseUrl) && !noTrainingByTerms(config)) {
    const sameDestination = stored?.config.provider === config.provider && stored.config.baseUrl === config.baseUrl;
    if (input.noTrainingConfirmed !== true && !(sameDestination && stored?.config.noTrainingConfirmed === true)) {
      throw new LocalAiError("privacy_confirmation");
    }
    config.noTrainingConfirmed = true;
  }
  await test(config);
  // Each task's own model is checked too, so a typo shows here rather than in the inbox.
  const tested = new Set([config.model]);
  for (const task of TASK_MODEL_GROUPS) {
    const own = config.taskModels?.[task];
    if (!own || tested.has(own)) continue;
    tested.add(own);
    try {
      await test({ ...config, model: own });
    } catch (error) {
      throw error instanceof LocalAiError ? new LocalAiError(error.code, task, error.detail) : error;
    }
  }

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
  await checked(db.from("llm_models").update({ enabled: false }).eq("connection_id", connection.id));
  const modelIds = new Map<string, string>();
  for (const key of tested) {
    const row = await checked<{ id: string }>(
      db.from("llm_models").upsert({
        connection_id: connection.id, model_key: key, name: key,
        // Every feature asks for JSON, most for tools, and attached pictures for
        // images. A workflow has only this model, so a request goes to it even if it
        // can't do one of these, and the failure shows in the connection status.
        capabilities: ["json", "tools", "image"], verified_at: now, verified_version: version, enabled: true,
      }, { onConflict: "connection_id,model_key" }).select("id").single(),
    );
    modelIds.set(key, row.id);
  }
  const routes = await checked<Array<{ workflow: string; version: number }>>(db.from("llm_workflow_routes").select("workflow,version"));
  const versions = new Map((routes ?? []).map((route) => [route.workflow, route.version]));
  await checked(db.from("llm_workflow_routes").upsert(
    LLM_WORKFLOWS.map((workflow) => ({ workflow, model_ids: [modelIds.get(workflowModel(config, workflow))!], version: (versions.get(workflow) ?? 0) + 1, updated_at: now })),
    { onConflict: "workflow" },
  ));
  await checked(db.from("local_ai_credentials").upsert(
    { connection_id: connection.id, encrypted_config: encryptSecret(JSON.stringify(config)), updated_at: now },
    { onConflict: "connection_id" },
  ));
  await syncLocalTriageWorker(db);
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
  await syncLocalTriageWorker(db);
}

/** The mail triage worker that runs on the provider saved in the desktop app. */
export const LOCAL_TRIAGE_WORKER_ID = "local-ai";
const LOCAL_TRIAGE_BATCH = 10;
const LOCAL_TRIAGE_CONCURRENCY = 2;

type WorkerRow = { id: string; enabled: boolean; traffic_share: number; llm_model_id: string | null; provider: string; model: string; batch_size: number; concurrency: number };

/**
 * Mail triage does not follow the workflow routes: a job runs only on an
 * enabled triage worker tied to a verified model (email_triage_worker_profiles).
 * The rows copied from the hosted service point at its own MiniMax and DeepSeek
 * accounts, which no desktop install has, so without this no email was ever
 * read by AI. This points one worker at the model that the triage route uses,
 * turns the hosted ones off, and hands it every waiting job. With no provider,
 * the worker is turned off and mail keeps its no-AI placement.
 *
 * Runs when the provider is saved or removed, and before each triage pass, which
 * repairs installs saved before this existed. It writes only when something differs.
 */
export async function syncLocalTriageWorker(db: DB = createSupabaseAdmin()): Promise<{ changed: boolean; moved: number }> {
  if (process.env.ALBARQUE_DESKTOP !== "1") return { changed: false, moved: 0 };
  const [connection, route, workers] = await Promise.all([
    checked<{ id: string; provider: string; enabled: boolean } | null>(
      db.from("llm_connections").select("id,provider,enabled").eq("runtime_ref", LOCAL_AI_RUNTIME_REF).is("deleted_at", null).maybeSingle(),
    ),
    checked<{ model_ids: string[] | null } | null>(
      db.from("llm_workflow_routes").select("model_ids").eq("workflow", "triage_email_event").maybeSingle(),
    ),
    checked<WorkerRow[]>(db.from("email_triage_worker_profiles").select("id,enabled,traffic_share,llm_model_id,provider,model,batch_size,concurrency")),
  ]);
  const modelId = connection?.enabled ? route?.model_ids?.[0] : undefined;
  const model = modelId
    ? await checked<{ id: string; model_key: string; connection_id: string; enabled: boolean } | null>(
      db.from("llm_models").select("id,model_key,connection_id,enabled").eq("id", modelId).maybeSingle(),
    )
    : null;
  const usable = connection && model && model.enabled && model.connection_id === connection.id ? model : null;
  const now = new Date().toISOString();
  let changed = false;
  const current = workers.find((worker) => worker.id === LOCAL_TRIAGE_WORKER_ID);

  if (!usable) {
    if (current?.enabled) {
      await checked(db.from("email_triage_worker_profiles").update({ enabled: false, updated_at: now }).eq("id", LOCAL_TRIAGE_WORKER_ID));
      changed = true;
    }
    return { changed, moved: 0 };
  }

  const desired = {
    display_name: "Your AI provider",
    provider: connection!.provider,
    model: `${connection!.provider}/${usable.model_key}`,
    rate_limit_scope: "local",
    llm_model_id: usable.id,
    enabled: true,
    batch_size: LOCAL_TRIAGE_BATCH,
    concurrency: LOCAL_TRIAGE_CONCURRENCY,
    traffic_share: 100,
  };
  const same = current && current.enabled && current.traffic_share === 100 && current.llm_model_id === usable.id &&
    current.provider === desired.provider && current.model === desired.model;
  if (!same) {
    await checked(db.from("email_triage_worker_profiles").upsert({ id: LOCAL_TRIAGE_WORKER_ID, ...desired, updated_at: now }, { onConflict: "id" }));
    changed = true;
  }
  // The hosted service's workers stay as rows (job history refers to them), switched off.
  for (const worker of workers) {
    if (worker.id === LOCAL_TRIAGE_WORKER_ID || (!worker.enabled && worker.traffic_share === 0)) continue;
    await checked(db.from("email_triage_worker_profiles").update({ enabled: false, traffic_share: 0, updated_at: now }).eq("id", worker.id));
    changed = true;
  }

  // Waiting jobs that no worker owns, or that an old worker owns, move to this one.
  const handOver = { worker_profile_id: LOCAL_TRIAGE_WORKER_ID, worker_assigned_at: now, worker_assignment_reason: "local_provider",
    last_error: null, run_after: now, updated_at: now };
  const unowned = await checked<Array<{ id: string }>>(
    db.from("email_triage_jobs").update(handOver).eq("status", "pending").is("worker_profile_id", null).select("id"),
  );
  const elsewhere = await checked<Array<{ id: string }>>(
    db.from("email_triage_jobs").update(handOver).eq("status", "pending").neq("worker_profile_id", LOCAL_TRIAGE_WORKER_ID).select("id"),
  );
  const moved = (unowned?.length ?? 0) + (elsewhere?.length ?? 0);
  return { changed: changed || moved > 0, moved };
}

export async function readLocalAiStatus(db: DB = createSupabaseAdmin()): Promise<LocalAiStatus> {
  requireDesktop();
  const stored = await readStored(db);
  if (!stored) return { configured: false };
  const { config, connection } = stored;
  const catalogProvider = config.provider === "compatible" ? undefined : aiCatalogProvider(config.provider);
  return {
    configured: true,
    ...(!isLoopbackAddress(config.baseUrl) ? {noTrainingConfirmed: trainingCleared(config)} : {}),
    provider: config.provider,
    providerName: catalogProvider?.name ?? null,
    baseUrl: config.baseUrl,
    model: config.model,
    taskModels: config.taskModels ?? {},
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
