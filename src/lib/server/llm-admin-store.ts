export class LlmAdminError extends Error {}
import { randomUUID } from "crypto";
import { LLM_WORKFLOW_GROUPS, groupOperations, type LlmWorkflowGroupId } from "@/lib/llm-workflow-groups";
import { verifySavedLlmCredential } from "./llm-credential-save";
import {
  LLM_WORKFLOWS,
  requiredLlmCapabilities,
  type LlmSnapshot,
  type LlmConnection,
  type LlmModel,
  type LlmRoute,
} from "@/lib/llm-admin";
import { createSupabaseAdmin } from "./supabase-admin";
import { llmGateway, llmGatewayErrorCode, LlmGatewayError, type GatewayLlmInventory } from "./llm-gateway";

function finiteTokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2_147_483_647
    ? value
    : null;
}
async function checked<T>(
  q: PromiseLike<{ data: T | null; error: { message: string } | null }>,
): Promise<T> {
  const r = await q;
  if (r.error) throw new LlmAdminError("LLM registry operation failed.");
  return r.data as T;
}
export async function getLlmSnapshot(routingOnly = false): Promise<LlmSnapshot> {
  const db = createSupabaseAdmin();
  const [connections, models, routes, activity, operations, checks] = await Promise.all([
    checked(db.from("llm_connections").select("*").order("name")),
    checked(db.from("llm_models").select("*").order("name")),
    checked(db.from("llm_workflow_routes").select("*").order("workflow")),
    routingOnly
      ? Promise.resolve([])
      : checked(
          db
            .from("llm_request_activity")
            .select(
              "id,connection_id,model_id,workflow,outcome,latency_ms,input_tokens,output_tokens,created_at",
            )
            .order("created_at", { ascending: false })
            .limit(100),
        ),
    routingOnly
      ? Promise.resolve([])
      : checked(
          db
            .from("llm_configuration_operations")
            .select("id,action,connection_id,status,error_code,created_at,before_state,after_state")
            .order("created_at", { ascending: false })
            .limit(50),
        ),
    routingOnly
      ? Promise.resolve([])
      : checked(
          db
            .from("llm_model_checks")
            .select("*")
            .order("checked_at", { ascending: false })
            .limit(200),
        ),
  ]);
  const { data: count, error } = routingOnly
    ? { data: 0, error: null }
    : await db.rpc("om_llm_blocked_job_count");
  if (error) throw new LlmAdminError("LLM blocked-job health is unavailable.");
  return {
    connections: (connections ?? []).filter((c: LlmConnection) => !c.deleted_at),
    models: (models ?? []).filter((m: LlmModel) => (connections ?? []).some((c: LlmConnection) => c.id === m.connection_id && !c.deleted_at)),
    routes: routes ?? [],
    activity: activity ?? [],
    operations: operations ?? [],
    checks: checks ?? [],
    blockedJobs: count ?? 0,
  } as LlmSnapshot;
}
async function refreshLlmHealth() {
  const db = createSupabaseAdmin();
  const stamp = new Date().toISOString();
  // Tests cannot change applied configuration. An uncertain test must be rerun after its bounded lease expires.
  await checked(
    db
      .from("llm_configuration_operations")
      .update({ status: "failed", error_code: "test_result_unconfirmed", completed_at: stamp })
      .eq("status", "pending")
      .eq("action", "test")
      .lt("created_at", new Date(Date.now() - 120000).toISOString()),
  );
  const pending = await checked<
    Array<{
      id: string;
      connection_id: string;
      after_state: { name?: string; provider?: string } | null;
      created_at: string;
    }>
  >(
    db
      .from("llm_configuration_operations")
      .select("id,connection_id,after_state,created_at")
      .eq("status", "pending")
      .in("action", ["configure", "rollback"])
      .limit(50),
  );
  if (pending.length) {
    const inventory = await llmGateway<GatewayLlmInventory>("inventory");
    for (const operation of pending) {
      const actual = inventory.connections.find((c) => c.operationId === operation.id);
      if (!operation.connection_id) continue;
      if (!actual) {
        if (Date.now() - Date.parse(operation.created_at) > 120000)
          await checked(
            db
              .from("llm_configuration_operations")
              .update({
                status: "failed",
                error_code: "runtime_change_not_applied",
                completed_at: stamp,
              })
              .eq("id", operation.id)
              .eq("status", "pending"),
          );
        continue;
      }
      await checked(
        db
          .from("llm_connections")
          .update({
            runtime_ref: actual.id,
            name: operation.after_state?.name ?? actual.name,
            provider: actual.provider,
            account_scope: actual.accountScope,
            desired_version: actual.version,
          })
          .eq("id", operation.connection_id),
      );
      await checked(
        db
          .from("llm_configuration_operations")
          .update({ status: "applied", error_code: null, completed_at: stamp })
          .eq("id", operation.id)
          .eq("status", "pending"),
      );
    }
  }
  const existing = await checked<LlmConnection[]>(db.from("llm_connections").select("*"));
  const models = await checked<LlmModel[]>(db.from("llm_models").select("*"));
  const requests = existing.filter((c) => !c.deleted_at).flatMap((c) => {
    const model = models.find((m) => m.connection_id === c.id);
    return model && c.applied_version > 0
      ? [{ id: c.runtime_ref, version: c.applied_version, model: model.model_key }]
      : [];
  });
  if (!requests.length) return;
  const results = await llmGateway<
    Array<{ id: string; version: number; ready: boolean; errorCode?: string }>
  >("readiness", { connections: requests.slice(0, 100) });
  for (const c of existing) {
    const actual = results.find((x) => x.id === c.runtime_ref && x.version === c.applied_version);
    if (!actual) continue;
    // Readiness restores transport health, not a new provider verification.
    const recoveredGateway = actual.ready && c.health === "unreachable" && c.error_code === "gateway_unavailable";
    await checked(
      db
        .from("llm_connections")
        .update({
          checked_at: stamp,
          credential_ready: actual.ready,
          health: recoveredGateway ? (c.last_success_at ? "working" : "untested") : ["authentication_failed", "insufficient_balance"].includes(c.health) ? c.health : !actual.ready
            ? actual.errorCode === "credential_unavailable"
              ? "authentication_failed"
              : "unreachable"
            : c.health,
          error_code: recoveredGateway ? null : !actual.ready ? (actual.errorCode ?? "readiness_unavailable") : c.error_code,
        })
        .eq("id", c.id)
        // Do not overwrite a concurrent explicit authentication/billing failure.
        .eq("health", c.health)
        .eq("applied_version", c.applied_version),
    );
  }
}
export async function importLlmConnections(actorId: string) {
  const db = createSupabaseAdmin();
  const inv = await llmGateway<GatewayLlmInventory>("inventory");
  const workers = await checked<
    Array<{
      id: string;
      provider: string;
      model: string;
      concurrency: number;
      enabled: boolean;
      traffic_share: number;
      llm_model_id?: string;
    }>
  >(db.from("email_triage_worker_profiles").select("*"));
  // Translate the historical stored identifier only; this is not a provider preference.
  const legacyRef = (model: string) => model.replace(/^minimax\//, "minimax-portal/");
  const wanted = new Set([
    ...workers.map((w) => legacyRef(w.model)),
    ...(inv.defaultModel ? [inv.defaultModel] : []),
  ]);
  for (const c of inv.connections) {
    const old = await checked<LlmConnection | null>(
      db.from("llm_connections").select("*").eq("runtime_ref", c.id).maybeSingle(),
    );
    if (old?.deleted_at) continue;
    const matchedWorkers = workers.filter((w) => legacyRef(w.model).startsWith(`${c.provider}/`));
    const row =
      old ??
      (await checked<LlmConnection>(
        db
          .from("llm_connections")
          .insert({
            name: c.name,
            provider: c.provider,
            account_scope: c.accountScope,
            runtime_ref: c.id,
            desired_version: c.version,
            applied_version: c.version,
            max_concurrency: Math.max(1, ...matchedWorkers.map((w) => w.concurrency)),
            enabled: false,
            credential_ready: c.ready,
            checked_at: new Date().toISOString(),
            health: c.ready ? "untested" : "authentication_failed",
            error_code: c.ready ? null : "credential_unavailable",
          })
          .select("*")
          .single(),
      ));
    const catalog = inv.providers.find((p) => p.id === c.provider)?.models ?? [];
    for (const key of c.modelIds.filter((key) => wanted.has(`${c.provider}/${key}`))) {
      const discovered = catalog.find((m) => m.id === key);
      if (!discovered) continue;
      const existing = await checked<LlmModel | null>(
        db
          .from("llm_models")
          .select("*")
          .eq("connection_id", row.id)
          .eq("model_key", key)
          .maybeSingle(),
      );
      const model =
        existing ??
        (await checked<LlmModel>(
          db
            .from("llm_models")
            .insert({
              connection_id: row.id,
              model_key: key,
              name: discovered.name,
              capabilities: discovered.capabilities,
            })
            .select("*")
            .single(),
        ));
      // Existing assignments stay on their original worker. Ambiguous provider accounts require manual selection.
      if (inv.connections.filter((x) => x.provider === c.provider).length === 1) {
        for (const w of matchedWorkers.filter(
          (w) => legacyRef(w.model) === `${c.provider}/${key}` && !w.llm_model_id,
        )) {
          await checked(
            db
              .from("email_triage_worker_profiles")
              .update({ llm_model_id: model.id })
              .eq("id", w.id)
              .is("llm_model_id", null),
          );
          w.llm_model_id = model.id;
        }
      }
    }
  }
  const snapshot = await getLlmSnapshot();
  const defaultModel = snapshot.models.find((m) => {
    const c = snapshot.connections.find((c) => c.id === m.connection_id);
    return `${c?.provider}/${m.model_key}` === inv.defaultModel;
  });
  const emailModels = workers
    .filter((w) => w.enabled && w.llm_model_id)
    .sort((a, b) => b.traffic_share - a.traffic_share)
    .map((w) => w.llm_model_id!);
  for (const workflow of LLM_WORKFLOWS) {
    if (snapshot.routes.some((r) => r.workflow === workflow)) continue;
    const ids = ["triage_email_event", "propose_workspace_updates_from_email"].includes(workflow)
      ? emailModels
      : defaultModel
        ? [defaultModel.id]
        : [];
    await checked(
      db
        .from("llm_workflow_routes")
        .upsert(
          { workflow, model_ids: ids, version: 1 },
          { onConflict: "workflow", ignoreDuplicates: true },
        ),
    );
  }
  await checked(
    db
      .from("llm_configuration_operations")
      .insert({
        actor_id: actorId,
        action: "import",
        status: "applied",
        completed_at: new Date().toISOString(),
      }),
  );
  return getLlmSnapshot();
}
export type LlmAdminCommand = {
  action:
    | "configure"
    | "test"
    | "activate"
    | "disable"
    | "delete"
    | "model"
    | "route"
    | "workflow_group"
    | "rollback"
    | "limit"
    | "worker"
    | "recover";
  fromWorkerId?: string | null;
  toWorkerId?: string;
  connectionId?: string;
  expectedVersion?: number;
  name?: string;
  provider?: string;
  credential?: string;
  authMethodId?: string;
  credentialKind?: 'api_key' | 'coding_plan';
  modelKey?: string;
  modelId?: string;
  workflow?: string;
  workflowGroup?: LlmWorkflowGroupId;
  expectedVersions?: Record<string, number>;
  modelIds?: string[];
  operationId?: string;
  maxConcurrency?: number;
};
export async function applyLlmCommand(actorId: string, input: LlmAdminCommand): Promise<LlmSnapshot> {
  const db = createSupabaseAdmin();
  const id = randomUUID();
  let runtimeApplied = false;
  let configuredConnectionId: string | undefined;
  let testedModel: LlmModel | null = null;
  let testStartedAt: number | null = null;
  let testUsage: { inputTokens: number | null; outputTokens: number | null } | null = null;
  let invalidTestOutput = false;
  if (
    ![
      "configure",
      "test",
      "activate",
      "disable",
      "delete",
      "model",
      "route",
      "workflow_group",
      "rollback",
      "limit",
      "worker",
      "recover",
    ].includes(input.action)
  )
    throw new LlmAdminError("Unknown LLM operation.");
  if (
    input.credential !== undefined &&
    (input.action !== "configure" ||
      typeof input.credential !== "string" ||
      input.credential.length > 16384)
  )
    throw new LlmAdminError("Invalid credential operation.");
  const connection = input.connectionId
    ? await checked<LlmConnection | null>(
        db.from("llm_connections").select("*").eq("id", input.connectionId).maybeSingle(),
      )
    : null;
  if (input.connectionId && (!connection || connection.deleted_at)) throw new LlmAdminError("Connection not found.");
  if (connection && input.expectedVersion !== connection.desired_version)
    throw new LlmAdminError("Configuration changed. Refresh before saving.");
  // Credential values are never persisted in operation metadata.
  await checked(
    db
      .from("llm_configuration_operations")
      .insert({
        id,
        actor_id: actorId,
        connection_id: connection?.id ?? null,
        action: input.action,
        before_state: connection ?? null,
      }),
  );
  try {
    if (input.action === "configure") {
      if (!input.name?.trim() || !input.provider || !input.credential?.trim())
        throw new LlmAdminError("Name, supported provider, and credential are required.");
      const inv = await llmGateway<GatewayLlmInventory>("inventory");
      const provider = inv.providers.find((p) => p.id === input.provider);
      if (!provider) throw new LlmAdminError("Provider is not installed.");
      if (connection && connection.provider !== input.provider)
        throw new LlmAdminError("Add a new connection to change provider or sign-in method.");
      if (provider.authMethods?.length && !input.authMethodId)
        throw new LlmAdminError("Choose a connection method and account region before saving.");
      if (input.authMethodId && !provider.authMethods?.some((m) => m.id === input.authMethodId))
        throw new LlmAdminError("This connection method is unavailable. Refresh the model catalog and try again.");
      if (provider.authMethods?.length === 0)
        throw new LlmAdminError("This provider does not support API-key setup. Add its API-key provider connection instead.");
      if (input.modelKey && !provider.models.some((m) => m.id === input.modelKey))
        throw new LlmAdminError("Choose a model offered by the selected provider.");
      if (input.credentialKind && !["api_key", "coding_plan"].includes(input.credentialKind))
        throw new LlmAdminError("Choose a supported credential type.");
      const target =
        connection ??
        (await checked<LlmConnection>(
          db
            .from("llm_connections")
            .insert({
              name: input.name.trim(),
              provider: input.provider,
              account_scope: `provider:${input.provider}`,
              runtime_ref: `pending:${id}`,
              desired_version: 0,
              applied_version: 0,
            })
            .select("*")
            .single(),
        ));
      await checked(
        db
          .from("llm_configuration_operations")
          .update({
            connection_id: target.id,
            after_state: { name: input.name.trim(), provider: input.provider, authMethodId: input.authMethodId, credentialKind: input.credentialKind, modelKey: input.modelKey },
          })
          .eq("id", id),
      );
      const result = await llmGateway<{ id: string; version: number; accountScope: string }>(
        "configure",
        {
          operationId: id,
          connectionId: connection?.runtime_ref.startsWith("pending:")
            ? undefined
            : connection?.runtime_ref,
          expectedVersion: connection?.desired_version || undefined,
          provider: input.provider,
          name: input.name.trim(),
          credential: input.credential,
          ...(input.authMethodId ? { authMethodId: input.authMethodId } : {}),
        },
      );
      runtimeApplied = true;
      const values = {
        name: input.name.trim(),
        provider: input.provider,
        runtime_ref: result.id,
        account_scope: result.accountScope,
        desired_version: result.version,
        ...(!connection
          ? {
              applied_version: 0,
              enabled: false,
              health: "untested",
              checked_at: null,
              last_success_at: null,
            }
          : {}),
      };
      await checked(db.from("llm_connections").update(values).eq("id", target.id));
      configuredConnectionId = target.id;
    } else if (input.action === "model") {
      if (!connection || !input.modelKey) throw new LlmAdminError("Connection and model are required.");
      const inv = await llmGateway<GatewayLlmInventory>("inventory");
      const model = inv.providers
        .find((p) => p.id === connection.provider)
        ?.models.find((m) => m.id === input.modelKey);
      if (!model) throw new LlmAdminError("Model is not supported by the installed provider.");
      await checked(
        db
          .from("llm_models")
          .upsert(
            {
              connection_id: connection.id,
              model_key: model.id,
              name: model.name,
              capabilities: model.capabilities,
            },
            { onConflict: "connection_id,model_key", ignoreDuplicates: true },
          ),
      );
    } else if (input.action === "recover") {
      if (!input.toWorkerId || input.fromWorkerId === input.toWorkerId)
        throw new LlmAdminError("Choose distinct source and target workers.");
      await checked(
        db.rpc("om_recover_llm_triage_jobs", {
          p_actor: actorId,
          p_from: input.fromWorkerId ?? null,
          p_to: input.toWorkerId,
          p_limit: 20,
          p_operation: id,
        }),
      );
    } else if (input.action === "limit") {
      if (
        !connection ||
        !Number.isInteger(input.maxConcurrency) ||
        input.maxConcurrency! < 1 ||
        input.maxConcurrency! > 100
      )
        throw new LlmAdminError("Concurrency must be between 1 and 100.");
      await checked(
        db
          .from("llm_connections")
          .update({ max_concurrency: input.maxConcurrency })
          .eq("id", connection.id),
      );
      await checked(
        db
          .from("llm_configuration_operations")
          .update({ after_state: { max_concurrency: input.maxConcurrency } })
          .eq("id", id),
      );
    } else if (input.action === "worker") {
      if (!connection || !input.modelId) throw new LlmAdminError("Choose a model.");
      const model = await checked<LlmModel | null>(
        db
          .from("llm_models")
          .select("*")
          .eq("id", input.modelId)
          .eq("connection_id", connection.id)
          .maybeSingle(),
      );
      if (
        !model?.enabled ||
        !model.verified_at ||
        model.verified_version !== connection.applied_version ||
        !connection.enabled
      )
        throw new LlmAdminError("Activate this model first.");
      await checked(
        db
          .from("email_triage_worker_profiles")
          .upsert(
            {
              id: `llm-${model.id}`,
              display_name: `${connection.name} / ${model.name}`,
              provider: connection.provider,
              model: `${connection.provider}/${model.model_key}`,
              rate_limit_scope: connection.account_scope,
              llm_model_id: model.id,
              enabled: false,
              batch_size: 20,
              concurrency: 1,
              traffic_share: 0,
              updated_by: actorId,
            },
            { onConflict: "id", ignoreDuplicates: true },
          ),
      );
    } else if (input.action === "test") {
      const model = await checked<LlmModel | null>(
        db
          .from("llm_models")
          .select("*")
          .eq("id", input.modelId)
          .eq("connection_id", connection?.id)
          .maybeSingle(),
      );
      if (!connection || !model) throw new LlmAdminError("Choose a registered model to test.");
      testedModel = model;
      testStartedAt = Date.now();
      const lease = await checked<string | null>(
        db.rpc("om_claim_llm_test_lease", { p_connection: connection.id }),
      );
      if (!lease) throw new LlmAdminError("Account capacity is currently in use. Retry the test shortly.");
      let result: {
        valid: boolean;
        capabilities: string[];
        errorCode?: "authentication_failed" | "insufficient_balance" | "rate_limited" | "unreachable" | "invalid_output";
        inputTokens?: unknown;
        outputTokens?: unknown;
      };
      try {
        result = await llmGateway<{ valid: boolean; capabilities: string[] }>("test", {
          connectionId: connection.runtime_ref,
          modelId: model.model_key,
          operationId: id,
          version: connection.desired_version,
        });
      } catch (error) {
        if (!(error instanceof LlmGatewayError && error.uncertain))
          await checked(db.from("llm_execution_leases").delete().eq("id", lease));
        throw error;
      }
      await checked(db.from("llm_execution_leases").delete().eq("id", lease));
      const stamp = new Date().toISOString();
      await checked(
        db
          .from("llm_model_checks")
          .upsert({
            model_id: model.id,
            version: connection.desired_version,
            valid: result.valid,
            checked_at: stamp,
            capabilities: result.capabilities,
          }),
      );
      testUsage = {
        inputTokens: finiteTokenCount(result.inputTokens),
        outputTokens: finiteTokenCount(result.outputTokens),
      };
      const testErrorCode = llmGatewayErrorCode(result.errorCode);
      if (testErrorCode && testErrorCode !== "invalid_output")
        throw new LlmGatewayError("Model verification failed.", false, testErrorCode);
      if (!result.valid) {
        invalidTestOutput = true;
        throw new LlmAdminError("Model returned invalid test output.");
      }
      if (connection.applied_version === connection.desired_version)
        await checked(
          db
            .from("llm_connections")
            .update({
              last_success_at: stamp,
              checked_at: stamp,
              health: "working",
              error_code: null,
              retry_after: null,
              credential_ready: true,
            })
            .eq("id", connection.id)
            .eq("runtime_ref", connection.runtime_ref)
            .eq("applied_version", connection.applied_version),
        );
    } else if (input.action === "workflow_group") {
      const group = LLM_WORKFLOW_GROUPS.find((g) => g.id === input.workflowGroup);
      if (!group || !input.expectedVersions || !Array.isArray(input.modelIds) || !input.modelIds.length || input.modelIds.length > 5 || new Set(input.modelIds).size !== input.modelIds.length)
        throw new LlmAdminError("Choose a workflow and distinct models.");
      const operations = groupOperations(group);
      if (Object.keys(input.expectedVersions).length !== operations.length || operations.some((mode) => !Number.isInteger(input.expectedVersions?.[mode]) || input.expectedVersions![mode] < 0))
        throw new LlmAdminError("Refresh workflow settings before saving.");
      await checked(db.rpc("om_set_llm_workflow_group", {
        p_group: group.id,
        p_routes: operations.map((workflow) => ({ workflow, version: input.expectedVersions![workflow], capabilities: requiredLlmCapabilities(workflow) })),
        p_models: input.modelIds,
        p_operation: id,
      }));
    } else if (input.action === "route") {
      if (
        !LLM_WORKFLOWS.includes(input.workflow as never) ||
        !Array.isArray(input.modelIds) ||
        input.modelIds.length < 1 ||
        input.modelIds.length > 5 ||
        new Set(input.modelIds).size !== input.modelIds.length
      )
        throw new LlmAdminError("Choose a workflow and distinct primary/alternative models.");
      const models = await checked<LlmModel[]>(
        db.from("llm_models").select("*").in("id", input.modelIds),
      );
      if (
        models.length !== input.modelIds.length ||
        models.some(
          (m) =>
            !m.enabled ||
            !m.verified_at ||
            !requiredLlmCapabilities(input.workflow as LlmRoute["workflow"]).every((capability) =>
              m.capabilities.includes(capability),
            ),
        )
      )
        throw new LlmAdminError("Routing requires enabled models with verified JSON capability.");
      const current = await checked<LlmRoute | null>(
        db.from("llm_workflow_routes").select("*").eq("workflow", input.workflow).maybeSingle(),
      );
      if ((current?.version ?? 0) !== input.expectedVersion)
        throw new LlmAdminError("Routing changed. Refresh before saving.");
      await checked(
        db.rpc("om_set_llm_route", {
          p_workflow: input.workflow,
          p_models: input.modelIds,
          p_version: input.expectedVersion,
          p_operation: id,
          p_capabilities: requiredLlmCapabilities(input.workflow as LlmRoute["workflow"]),
        }),
      );
    } else if (input.action === "delete") {
      if (!connection) throw new LlmAdminError("Connection is required.");
      const removed = await db.rpc("om_delete_llm_connection", { p_connection: connection.id, p_version: connection.desired_version, p_operation: id });
      if (removed.error) throw new LlmAdminError("Could not delete connection. Disable it, remove its workflow assignments, disable assigned Inbox workers, and wait for active requests to finish before retrying.");
    } else if (input.action === "activate" || input.action === "disable") {
      if (!connection) throw new LlmAdminError("Connection is required.");
      if (input.action === "activate") {
        await checked(
          db.rpc("om_activate_llm_connection", {
            p_connection: connection.id,
            p_version: connection.desired_version,
            p_operation: id,
          }),
        );
      } else {
        await checked(
          db.from("llm_connections").update({ enabled: false }).eq("id", connection.id),
        );
      }
    } else {
      if (!connection || !input.operationId)
        throw new LlmAdminError("Connection and previous operation are required.");
      const target = await checked<{ id: string } | null>(
        db
          .from("llm_configuration_operations")
          .select("id")
          .eq("id", input.operationId)
          .eq("connection_id", connection.id)
          .eq("status", "applied")
          .in("action", ["configure", "rollback"])
          .maybeSingle(),
      );
      if (!target) throw new LlmAdminError("Rollback revision does not belong to this connection.");
      const result = await llmGateway<{ version: number }>("rollback", {
        connectionId: connection.runtime_ref,
        targetOperationId: input.operationId,
        operationId: id,
        expectedVersion: connection.desired_version,
      });
      runtimeApplied = true;
      await checked(
        db
          .from("llm_connections")
          .update({ desired_version: result.version })
          .eq("id", connection.id),
      );
    }
    await checked(
      db
        .from("llm_configuration_operations")
        .update({ status: "applied", completed_at: new Date().toISOString() })
        .eq("id", id),
    );
  } catch (error) {
    const testFailure =
      input.action === "test" &&
      connection &&
      testedModel &&
      error instanceof LlmGatewayError &&
      error.code &&
      error.code !== "invalid_output";
    const invalidTestFailure = input.action === "test" && connection && testedModel && invalidTestOutput;
    const model = testedModel;
    if ((testFailure || invalidTestFailure) && model) {
      const stamp = new Date().toISOString();
      await checked(
        db.from("llm_request_activity").insert({
          connection_id: connection.id,
          model_id: model.id,
          workflow: "admin_test",
          outcome: testFailure ? error.code : "invalid_output",
          latency_ms: testStartedAt === null ? null : Date.now() - testStartedAt,
          input_tokens: testUsage?.inputTokens ?? null,
          output_tokens: testUsage?.outputTokens ?? null,
        }),
      );
      if (testFailure && connection.applied_version === connection.desired_version)
        await checked(
          db
            .from("llm_connections")
            .update({
              health: error.code,
              error_code: error.code,
              checked_at: stamp,
              ...(error.code === "authentication_failed" ? { credential_ready: false } : {}),
            })
            // Candidate verification must never overwrite a different applied credential.
            .eq("id", connection.id)
            .eq("runtime_ref", connection.runtime_ref)
            .eq("applied_version", connection.applied_version)
            .eq("desired_version", connection.desired_version),
        );
    }
    await checked(
      db
        .from("llm_configuration_operations")
        .update({
          status:
            runtimeApplied || (error instanceof LlmGatewayError && error.uncertain)
              ? "pending"
              : "failed",
          error_code: runtimeApplied
            ? "reconciliation_required"
            : error instanceof LlmGatewayError && error.uncertain
              ? "confirmation_pending"
              : error instanceof LlmGatewayError && error.code
                ? error.code
                : "operation_failed",
          completed_at:
            runtimeApplied || (error instanceof LlmGatewayError && error.uncertain)
              ? null
              : new Date().toISOString(),
        })
        .eq("id", id),
    );
    throw error;
  }
  await checked(db.rpc("om_refresh_llm_job_blocks"));
  const snapshot = await getLlmSnapshot();
  if (configuredConnectionId) {
    return verifySavedLlmCredential(configuredConnectionId, snapshot, {
      command: (command) => applyLlmCommand(actorId, command),
      inventory: () => llmGateway<GatewayLlmInventory>("inventory"),
      modelKey: input.modelKey,
    });
  }
  return snapshot;
}

export async function refreshLlmHealthIfDue() {
  // The desktop app has no gateway; its own provider's health is kept current by use.
  if (process.env.ALBARQUE_DESKTOP === "1") {
    const result = await (await import("./local-ai")).refreshLocalAiHealth();
    // As on the host: jobs marked LLM_BLOCKED while the provider was down go back to waiting once it is ready.
    await checked(createSupabaseAdmin().rpc("om_refresh_llm_job_blocks"));
    return result;
  }
  const db = createSupabaseAdmin();
  const { data, error } = await db.rpc("om_claim_llm_health_refresh");
  if (error) throw new LlmAdminError("Health refresh claim failed.");
  if (!data) return { checked: false };
  try {
    await refreshLlmHealth();
    await checked(db.rpc("om_refresh_llm_job_blocks"));
    return { checked: true };
  } catch {
    await db
      .from("llm_connections")
      .update({ health: "unreachable", error_code: "gateway_unavailable" })
      // A routine gateway outage is not evidence that a confirmed account block cleared.
      // Only an explicit successful verification may replace these terminal health states.
      .not("health", "in", "(authentication_failed,insufficient_balance)");
    return { checked: false, error: "gateway_unavailable" };
  }
}
