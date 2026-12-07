import { createSupabaseAdmin } from "./supabase-admin";

type SupabaseLike = ReturnType<typeof createSupabaseAdmin>;

export const emailTriageWorkerControlActions = ["run_now", "resume_and_run_now", "pause_recovery"] as const;
export type EmailTriageWorkerControlAction = typeof emailTriageWorkerControlActions[number];
type EmailTriageWorkerHostPlatform = "windows" | "linux";
type EmailTriageWorkerExecutorKind = "windows_task_scheduler" | "systemd_timer";
type EmailTriageWorkerCycleStatus = "running" | "succeeded" | "failed";

export type EmailTriageWorkerHostHeartbeat = {
  hostId: string;
  platform: EmailTriageWorkerHostPlatform;
  executorKind: EmailTriageWorkerExecutorKind;
  agentVersion: string;
  taskEnabled: boolean;
  taskState: string;
  nextRunAt?: string;
  lastTaskResult?: number;
  lastCycleStartedAt?: string;
  lastCycleCompletedAt?: string;
  lastCycleStatus?: EmailTriageWorkerCycleStatus;
  lastCycleStage?: string;
  lastCycleError?: string;
};

export type EmailTriageWorkerControlCommand = {
  id: string;
  hostId: string;
  action: EmailTriageWorkerControlAction;
  status: "queued" | "claimed" | "completed" | "failed" | "expired";
  requestedAt: string;
  requestedBy?: string;
  claimedAt?: string;
  completedAt?: string;
  resultSummary?: string;
};

export type EmailTriageWorkerControlHost = EmailTriageWorkerHostHeartbeat & {
  active: boolean;
  lastHeartbeatAt: string;
  liveness: "online" | "stale" | "offline";
};

const staleAfterMs = 45_000;
const offlineAfterMs = 90_000;
const hostIdPattern = /^[a-z0-9][a-z0-9_-]{2,95}$/i;
const summaryPattern = /^[\p{L}\p{N}\s.,:;()/_-]*$/u;

export function isEmailTriageWorkerControlAuthorized(
  value: string | null | undefined,
  env: { ALBARQUE_TRIAGE_WORKER_CONTROL_TOKEN?: string } = process.env as { ALBARQUE_TRIAGE_WORKER_CONTROL_TOKEN?: string }
) {
  const expected = env.ALBARQUE_TRIAGE_WORKER_CONTROL_TOKEN?.trim();
  return Boolean(expected && value && value === expected);
}

export function parseEmailTriageWorkerHeartbeat(value: unknown): EmailTriageWorkerHostHeartbeat {
  if (!value || typeof value !== "object") throw new Error("Worker heartbeat body is required.");
  const body = value as Record<string, unknown>;
  const hostId = requireString(body.hostId, "hostId", 96);
  if (!hostIdPattern.test(hostId)) throw new Error("hostId is invalid.");
  const platform = requireEnum(body.platform, "platform", ["windows", "linux"] as const);
  const executorKind = requireEnum(body.executorKind, "executorKind", ["windows_task_scheduler", "systemd_timer"] as const);
  if ((platform === "windows") !== (executorKind === "windows_task_scheduler")) {
    throw new Error("platform and executorKind do not match.");
  }
  const result: EmailTriageWorkerHostHeartbeat = {
    hostId,
    platform,
    executorKind,
    agentVersion: requireString(body.agentVersion, "agentVersion", 64),
    taskEnabled: body.taskEnabled === true,
    taskState: requireString(body.taskState, "taskState", 64),
    nextRunAt: parseOptionalDate(body.nextRunAt, "nextRunAt"),
    lastTaskResult: parseOptionalInteger(body.lastTaskResult, "lastTaskResult"),
    lastCycleStartedAt: parseOptionalDate(body.lastCycleStartedAt, "lastCycleStartedAt"),
    lastCycleCompletedAt: parseOptionalDate(body.lastCycleCompletedAt, "lastCycleCompletedAt"),
    lastCycleStatus: body.lastCycleStatus == null ? undefined : requireEnum(body.lastCycleStatus, "lastCycleStatus", ["running", "succeeded", "failed"] as const),
    lastCycleStage: sanitizeSummary(body.lastCycleStage),
    lastCycleError: sanitizeSummary(body.lastCycleError)
  };
  return Object.fromEntries(Object.entries(result).filter(([, item]) => item !== undefined)) as EmailTriageWorkerHostHeartbeat;
}

export async function recordEmailTriageWorkerHeartbeat(
  heartbeat: EmailTriageWorkerHostHeartbeat,
  db: SupabaseLike = createSupabaseAdmin()
) {
  const { data: activeHosts, error: activeError } = await db
    .from("email_triage_worker_hosts")
    .select("id")
    .eq("active", true)
    .neq("id", heartbeat.hostId);
  if (activeError) throw new Error(activeError.message);
  if ((activeHosts?.length ?? 0) > 0) throw new Error("Another active triage recovery host is already registered.");
  const now = new Date().toISOString();
  const { data, error } = await db
    .from("email_triage_worker_hosts")
    .upsert({
      id: heartbeat.hostId,
      platform: heartbeat.platform,
      executor_kind: heartbeat.executorKind,
      active: true,
      agent_version: heartbeat.agentVersion,
      last_heartbeat_at: now,
      task_enabled: heartbeat.taskEnabled,
      task_state: heartbeat.taskState,
      next_run_at: heartbeat.nextRunAt ?? null,
      last_task_result: heartbeat.lastTaskResult ?? null,
      last_cycle_started_at: heartbeat.lastCycleStartedAt ?? null,
      last_cycle_completed_at: heartbeat.lastCycleCompletedAt ?? null,
      last_cycle_status: heartbeat.lastCycleStatus ?? null,
      last_cycle_stage: heartbeat.lastCycleStage ?? null,
      last_cycle_error: heartbeat.lastCycleError ?? null,
      updated_at: now
    }, { onConflict: "id" })
    .select("id,platform,executor_kind,active,agent_version,last_heartbeat_at,task_enabled,task_state,next_run_at,last_task_result,last_cycle_started_at,last_cycle_completed_at,last_cycle_status,last_cycle_stage,last_cycle_error")
    .single();
  if (error || !data) throw new Error(error?.message ?? "Could not record worker heartbeat.");
  return mapHost(data as Record<string, unknown>);
}

export async function getEmailTriageWorkerControlOverview(db: SupabaseLike = createSupabaseAdmin()) {
  const [{ data: hosts, error: hostsError }, { data: commands, error: commandsError }] = await Promise.all([
    db.from("email_triage_worker_hosts").select("id,platform,executor_kind,active,agent_version,last_heartbeat_at,task_enabled,task_state,next_run_at,last_task_result,last_cycle_started_at,last_cycle_completed_at,last_cycle_status,last_cycle_stage,last_cycle_error").order("last_heartbeat_at", { ascending: false }),
    db.from("email_triage_worker_control_commands").select("id,host_id,action,status,requested_at,requested_by,claimed_at,completed_at,result_summary").order("requested_at", { ascending: false }).limit(12)
  ]);
  if (hostsError) throw new Error(hostsError.message);
  if (commandsError) throw new Error(commandsError.message);
  return {
    hosts: (hosts ?? []).map((host) => mapHost(host as Record<string, unknown>)),
    commands: (commands ?? []).map((command) => mapCommand(command as Record<string, unknown>)),
    staleAfterSeconds: staleAfterMs / 1000,
    offlineAfterSeconds: offlineAfterMs / 1000
  };
}

export async function queueEmailTriageWorkerControlCommand(
  actorUserId: string,
  hostId: string,
  action: EmailTriageWorkerControlAction,
  db: SupabaseLike = createSupabaseAdmin()
) {
  if (!hostIdPattern.test(hostId)) throw new Error("hostId is invalid.");
  if (!emailTriageWorkerControlActions.includes(action)) throw new Error("Unsupported worker control action.");
  const { data: host, error: hostError } = await db.from("email_triage_worker_hosts").select("id,active").eq("id", hostId).maybeSingle();
  if (hostError) throw new Error(hostError.message);
  if (!host || host.active !== true) throw new Error("The selected recovery host is not active.");
  const { data, error } = await db
    .from("email_triage_worker_control_commands")
    .insert({ host_id: hostId, action, requested_by: actorUserId })
    .select("id,host_id,action,status,requested_at,requested_by,claimed_at,completed_at,result_summary")
    .single();
  if (error || !data) {
    if (error?.code === "23505") throw new Error("A recovery control command is already in progress for this host.");
    throw new Error(error?.message ?? "Could not queue worker control command.");
  }
  const command = mapCommand(data as Record<string, unknown>);
  const { error: auditError } = await db.from("email_triage_worker_control_command_events").insert({
    command_id: command.id,
    event_type: "queued",
    actor_user_id: actorUserId
  });
  if (auditError) throw new Error(auditError.message);
  return command;
}

export async function claimEmailTriageWorkerControlCommand(
  hostId: string,
  leaseToken: string,
  db: SupabaseLike = createSupabaseAdmin()
) {
  const { data, error } = await db.rpc("om_claim_email_triage_worker_control_commands", {
    p_host_id: hostId,
    p_lease_token: leaseToken,
    p_lease_seconds: 60
  });
  if (error) throw new Error(error.message);
  const command = Array.isArray(data) ? data[0] : null;
  if (!command) return null;
  const mapped = mapCommand(command as Record<string, unknown>);
  const { error: auditError } = await db.from("email_triage_worker_control_command_events").insert({
    command_id: mapped.id,
    event_type: "claimed",
    host_id: hostId
  });
  if (auditError) throw new Error(auditError.message);
  return mapped;
}

export async function completeEmailTriageWorkerControlCommand(
  commandId: string,
  hostId: string,
  leaseToken: string,
  succeeded: boolean,
  resultSummary: unknown,
  db: SupabaseLike = createSupabaseAdmin()
) {
  const { data, error } = await db.rpc("om_complete_email_triage_worker_control_command", {
    p_command_id: commandId,
    p_host_id: hostId,
    p_lease_token: leaseToken,
    p_succeeded: succeeded,
    p_result_summary: sanitizeSummary(resultSummary) ?? null
  });
  if (error) throw new Error(error.message);
  if (data !== true) throw new Error("Worker control command lease is no longer valid.");
}

function sanitizeSummary(value: unknown) {
  if (typeof value !== "string") return undefined;
  const compact = value.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
  if (!compact || !summaryPattern.test(compact)) return undefined;
  return compact.replace(/(bearer|token|secret|key)\s+[a-z0-9._~+\/-]{8,}/gi, "$1 [REDACTED]").slice(0, 500);
}

function mapHost(row: Record<string, unknown>): EmailTriageWorkerControlHost {
  const lastHeartbeatAt = String(row.last_heartbeat_at);
  const age = Date.now() - new Date(lastHeartbeatAt).getTime();
  const liveness = !Number.isFinite(age) || age > offlineAfterMs ? "offline" : age > staleAfterMs ? "stale" : "online";
  return {
    hostId: String(row.id),
    platform: row.platform as EmailTriageWorkerHostPlatform,
    executorKind: row.executor_kind as EmailTriageWorkerExecutorKind,
    active: row.active === true,
    agentVersion: String(row.agent_version),
    lastHeartbeatAt,
    liveness,
    taskEnabled: row.task_enabled === true,
    taskState: String(row.task_state ?? "unknown"),
    nextRunAt: asOptionalString(row.next_run_at),
    lastTaskResult: typeof row.last_task_result === "number" ? row.last_task_result : undefined,
    lastCycleStartedAt: asOptionalString(row.last_cycle_started_at),
    lastCycleCompletedAt: asOptionalString(row.last_cycle_completed_at),
    lastCycleStatus: row.last_cycle_status as EmailTriageWorkerCycleStatus | undefined,
    lastCycleStage: sanitizeSummary(row.last_cycle_stage),
    lastCycleError: sanitizeSummary(row.last_cycle_error)
  };
}

function mapCommand(row: Record<string, unknown>): EmailTriageWorkerControlCommand {
  return {
    id: String(row.id), hostId: String(row.host_id), action: row.action as EmailTriageWorkerControlAction,
    status: row.status as EmailTriageWorkerControlCommand["status"], requestedAt: String(row.requested_at),
    requestedBy: asOptionalString(row.requested_by), claimedAt: asOptionalString(row.claimed_at),
    completedAt: asOptionalString(row.completed_at), resultSummary: sanitizeSummary(row.result_summary)
  };
}

function requireString(value: unknown, field: string, maxLength: number) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) throw new Error(`${field} is invalid.`);
  return value.trim();
}
function requireEnum<T extends readonly string[]>(value: unknown, field: string, allowed: T): T[number] {
  if (typeof value !== "string" || !allowed.includes(value)) throw new Error(`${field} is invalid.`);
  return value as T[number];
}
function parseOptionalDate(value: unknown, field: string) {
  if (value == null || value === "") return undefined;
  if (typeof value !== "string" || Number.isNaN(new Date(value).getTime())) throw new Error(`${field} is invalid.`);
  return new Date(value).toISOString();
}
function parseOptionalInteger(value: unknown, field: string) {
  if (value == null || value === "") return undefined;
  if (!Number.isInteger(value) || Math.abs(value as number) > 2_147_483_647) throw new Error(`${field} is invalid.`);
  return value as number;
}
function asOptionalString(value: unknown) { return typeof value === "string" && value ? value : undefined; }
