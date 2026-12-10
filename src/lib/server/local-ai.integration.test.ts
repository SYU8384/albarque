// @vitest-environment node
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LLM_WORKFLOWS, requiredLlmCapabilities } from "@/lib/llm-admin";
import { planLlmCandidates } from "@/lib/llm-routing";
import { isRoutableLlm } from "@/lib/llm-canonical";
import { openLocalDatabase, type LocalDatabase } from "./local-db/database";
import { createLocalSupabaseClient } from "./local-db/client";
import { aiCatalogProvider } from "./ai-catalog";
import { LOCAL_TRIAGE_WORKER_ID, LocalAiError, localAiConfig, localAiTarget, readLocalAiStatus, refreshLocalAiHealth, removeLocalAiProvider, saveLocalAiProvider, syncLocalTriageWorker } from "./local-ai";
import { resolveConnection } from "./model-call/connection";

// A model call reads the saved provider through the server's own client: here, the test database.
const local = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => local.db }));

let database: LocalDatabase;
let db: ReturnType<typeof createLocalSupabaseClient>;

beforeAll(async () => {
  database = await openLocalDatabase({ migrationsDir: path.join(process.cwd(), "db/migrations") });
  db = createLocalSupabaseClient("service_role", async () => database);
  local.db = db;
}, 120_000);
afterAll(async () => { await database?.close(); });
beforeEach(() => {
  vi.stubEnv("ALBARQUE_DESKTOP", "1");
  vi.stubEnv("ALBARQUE_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("ALBARQUE_DIRECT_CONNECTIONS", "");
  vi.stubEnv("ALBARQUE_RUNTIME_URL", ""); vi.stubEnv("ALBARQUE_RUNTIME_TOKEN", "");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await database.pg.exec("delete from public.local_ai_credentials; update public.llm_workflow_routes set model_ids='{}'; update public.llm_connections set deleted_at=now(), enabled=false, runtime_ref='removed:'||id where runtime_ref='local-ai';");
});

const passes = vi.fn(async () => {});
const snapshot = async () => ({
  connections: (await database.pg.query("select * from public.llm_connections")).rows,
  models: (await database.pg.query("select * from public.llm_models")).rows,
  routes: (await database.pg.query("select * from public.llm_workflow_routes")).rows,
}) as never;

describe("saving your own AI provider", () => {
  it("makes the model the route for every AI feature, ready for routing", async () => {
    const status = await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "anthropic", apiKey: "sk-ant-secret-1234", model: "claude-example" }, db, passes);
    expect(status).toMatchObject({ configured: true, provider: "anthropic", providerName: "Anthropic", baseUrl: "https://api.anthropic.com/v1", model: "claude-example", toolCall: null, health: "working" });
    expect(status.configured && status.keyHint).not.toContain("secret");
    const plan = await snapshot();
    for (const workflow of LLM_WORKFLOWS) {
      const candidates = planLlmCandidates(plan, workflow, undefined, requiredLlmCapabilities(workflow));
      expect(candidates.map((c) => c.model.model_key), workflow).toEqual(["claude-example"]);
      expect(isRoutableLlm(candidates[0].connection.provider, candidates[0].model.model_key)).toBe(true);
    }
    expect(await resolveConnection("local-ai", 1, "claude-example")).toEqual({ baseUrl: "https://api.anthropic.com/v1", apiKey: "sk-ant-secret-1234", protocol: "anthropic" });
  });

  it("stores the key only in encrypted form", async () => {
    await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "openai", apiKey: "sk-plain-visible-key", model: "gpt-6-luna" }, db, passes);
    const { rows } = await database.pg.query<{ encrypted_config: string }>("select encrypted_config from public.local_ai_credentials");
    expect(rows).toHaveLength(1);
    expect(rows[0].encrypted_config).not.toContain("sk-plain-visible-key");
    const dump = JSON.stringify((await database.pg.query("select * from public.llm_connections")).rows);
    expect(dump).not.toContain("sk-plain-visible-key");
  });

  it("changes nothing when the test call fails", async () => {
    await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "openai", apiKey: "sk-good", model: "gpt-6-luna" }, db, passes);
    const failing = vi.fn(async () => { throw new LocalAiError("authentication_failed"); });
    await expect(saveLocalAiProvider({ noTrainingConfirmed: true, provider: "openai", apiKey: "sk-bad", model: "other-model" }, db, failing)).rejects.toMatchObject({ code: "authentication_failed" });
    expect(await readLocalAiStatus(db)).toMatchObject({ model: "gpt-6-luna" });
    expect((await localAiTarget(db))?.connection.apiKey).toBe("sk-good");
  });

  it("keeps the saved key when the field is left blank, and moves every route to a new model", async () => {
    await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "openai", apiKey: "sk-keep-me", model: "gpt-6-luna" }, db, passes);
    await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "openai", model: "gpt-other" }, db, passes);
    expect((await localAiTarget(db))?.connection).toMatchObject({ apiKey: "sk-keep-me", protocol: "openai-responses" });
    const candidates = planLlmCandidates(await snapshot(), "chat", undefined, requiredLlmCapabilities("chat"));
    expect(candidates.map((c) => c.model.model_key)).toEqual(["gpt-other"]);
  });

  it("routes a task to its own model and every other workflow to the main one, testing each model once", async () => {
    const test = vi.fn(async (_config: { model: string }) => {});
    const status = await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "openai", apiKey: "sk-tasks", model: "gpt-6-luna",
      taskModels: { manager: "gpt-6.2-sol", email_assistance: "gpt-6.2-sol", inbox: " ", work: "gpt-6-luna", unknown: "x" } }, db, test);
    expect(status).toMatchObject({ model: "gpt-6-luna", taskModels: { manager: "gpt-6.2-sol", email_assistance: "gpt-6.2-sol" } });
    expect(test.mock.calls.map(([config]) => config.model)).toEqual(["gpt-6-luna", "gpt-6.2-sol"]);
    const plan = await snapshot();
    const routed = (workflow: (typeof LLM_WORKFLOWS)[number]) => planLlmCandidates(plan, workflow, undefined, requiredLlmCapabilities(workflow)).map((c) => c.model.model_key);
    expect(routed("chat")).toEqual(["gpt-6.2-sol"]);
    expect(routed("process_email_event")).toEqual(["gpt-6.2-sol"]);
    expect(routed("triage_email_event")).toEqual(["gpt-6-luna"]);
    expect(routed("product_feedback_analysis")).toEqual(["gpt-6-luna"]);
    // Saving again without them sends every workflow back to the main model.
    await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "openai", model: "gpt-6-luna" }, db, passes);
    expect(planLlmCandidates(await snapshot(), "chat", undefined, requiredLlmCapabilities("chat")).map((c) => c.model.model_key)).toEqual(["gpt-6-luna"]);
    expect(await readLocalAiStatus(db)).toMatchObject({ taskModels: {} });
  });

  it("names the task whose own model failed its test, and saves nothing", async () => {
    const failing = vi.fn(async (config: { model: string }) => { if (config.model === "gpt-typo") throw new LocalAiError("unreachable"); });
    await expect(saveLocalAiProvider({ noTrainingConfirmed: true, provider: "openai", apiKey: "sk-t", model: "gpt-6-luna", taskModels: { inbox: "gpt-typo" } }, db, failing))
      .rejects.toMatchObject({ code: "unreachable", task: "inbox" });
    expect(await readLocalAiStatus(db)).toEqual({ configured: false });
  });

  it("reads the saved provider for each call, and keeps nothing in the environment", async () => {
    await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "compatible", baseUrl: "http://localhost:11434/v1/", model: "llama-local" }, db, passes);
    expect(await resolveConnection("local-ai", 1, "llama-local")).toEqual({ baseUrl: "http://localhost:11434/v1", apiKey: "none", protocol: "openai" });
    expect(process.env.ALBARQUE_DIRECT_CONNECTIONS).toBe("");
    expect(await readLocalAiStatus(db)).toMatchObject({ keyHint: null });
  });

  it("forgets the key and turns AI off when removed", async () => {
    await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "openai", apiKey: "sk-remove", model: "gpt-6-luna" }, db, passes);
    await removeLocalAiProvider(db);
    expect(await readLocalAiStatus(db)).toEqual({ configured: false });
    // Nothing to call: the failure says the connection could not be resolved, before any model.
    await expect(resolveConnection("local-ai", 1, "gpt-6-luna")).rejects.toMatchObject({ beforeInference: true, diagnostic: { stage: "connection_resolution" } });
    expect((await database.pg.query("select * from public.local_ai_credentials")).rows).toHaveLength(0);
    expect(planLlmCandidates(await snapshot(), "chat", undefined, requiredLlmCapabilities("chat"))).toEqual([]);
    // A new provider can be added afterwards.
    await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "openai", apiKey: "sk-again", model: "gpt-6-luna" }, db, passes);
    expect(await readLocalAiStatus(db)).toMatchObject({ configured: true });
  });

  it("keeps a quiet connection fresh, but not one whose key was rejected", async () => {
    await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "openai", apiKey: "sk-x", model: "gpt-6-luna" }, db, passes);
    await database.pg.exec("update public.llm_connections set checked_at = now() - interval '1 hour' where runtime_ref='local-ai'");
    await refreshLocalAiHealth(db);
    expect(planLlmCandidates(await snapshot(), "chat", undefined, requiredLlmCapabilities("chat"))).toHaveLength(1);
    await database.pg.exec("update public.llm_connections set health='authentication_failed', checked_at = now() - interval '1 hour' where runtime_ref='local-ai'");
    await refreshLocalAiHealth(db);
    expect(planLlmCandidates(await snapshot(), "chat", undefined, requiredLlmCapabilities("chat"))).toEqual([]);
  });

  it("works only in the desktop app", async () => {
    vi.stubEnv("ALBARQUE_DESKTOP", "");
    await expect(saveLocalAiProvider({ noTrainingConfirmed: true, provider: "openai", apiKey: "k", model: "m" }, db, passes)).rejects.toMatchObject({ code: "not_desktop" });
  });
});

describe("localAiConfig", () => {
  it("needs a key for OpenAI and Anthropic, but not for a local server", () => {
    expect(() => localAiConfig({ provider: "openai", model: "m" })).toThrow(expect.objectContaining({ code: "key_required" }));
    expect(localAiConfig({ provider: "compatible", baseUrl: "http://127.0.0.1:1234/v1", model: "m" }).apiKey).toBe("none");
  });
  it("refuses plain HTTP to another computer and addresses with credentials", () => {
    for (const baseUrl of ["http://192.168.1.5:11434/v1", "https://user:pass@example.com/v1", "https://example.com/v1?x=1", "ftp://example.com", "not a url"]) {
      expect(() => localAiConfig({ provider: "compatible", baseUrl, model: "m" }), baseUrl).toThrow(expect.objectContaining({ code: "invalid_address" }));
    }
    expect(localAiConfig({ provider: "compatible", baseUrl: "https://api.deepseek.com/v1", apiKey: "k", model: "deepseek-chat" }).baseUrl).toBe("https://api.deepseek.com/v1");
  });
  it("does not carry a saved key to a different provider", () => {
    const saved = localAiConfig({ provider: "openai", apiKey: "sk-openai", model: "m" });
    expect(() => localAiConfig({ provider: "anthropic", model: "m" }, saved)).toThrow(expect.objectContaining({ code: "key_required" }));
  });
  it("takes the address and format from the catalog, per model on a gateway like OpenCode Zen", () => {
    const go = aiCatalogProvider("opencode")!;
    const anthropicStyle = go.models.find((m) => m.protocol === "anthropic")!;
    expect(localAiConfig({ provider: "opencode", apiKey: "go-key", model: "some-new-model" })).toMatchObject({ baseUrl: go.baseUrl, protocol: "openai" });
    expect(localAiConfig({ provider: "opencode", apiKey: "go-key", model: anthropicStyle.id })).toMatchObject({ baseUrl: anthropicStyle.baseUrl, protocol: "anthropic" });
    // Moving to a model at another address on the same gateway keeps the key.
    const saved = localAiConfig({ provider: "opencode", apiKey: "go-key", model: "some-new-model" });
    expect(localAiConfig({ provider: "opencode", model: anthropicStyle.id }, saved).apiKey).toBe("go-key");
  });
  it("refuses a task model at another address or in another format of the same gateway", () => {
    const go = aiCatalogProvider("opencode")!;
    const anthropicStyle = go.models.find((m) => m.protocol === "anthropic")!;
    expect(() => localAiConfig({ provider: "opencode", apiKey: "go-key", model: "some-new-model", taskModels: { manager: anthropicStyle.id } }))
      .toThrow(expect.objectContaining({ code: "task_model_address", task: "manager" }));
    expect(localAiConfig({ provider: "opencode", apiKey: "go-key", model: "some-new-model", taskModels: { manager: "another-model" } }).taskModels).toEqual({ manager: "another-model" });
    expect(() => localAiConfig({ provider: "openai", apiKey: "k", model: "m", taskModels: { inbox: "bad name" } })).toThrow(expect.objectContaining({ code: "invalid_model", task: "inbox" }));
  });
  it("needs no key for a catalog server on this computer, and refuses an unknown provider", () => {
    expect(localAiConfig({ provider: "ollama", model: "llama3.3" })).toEqual({ provider: "ollama", baseUrl: "http://localhost:11434/v1", apiKey: "none", model: "llama3.3", protocol: "openai" });
    expect(() => localAiConfig({ provider: "not-a-provider", apiKey: "k", model: "m" })).toThrow(expect.objectContaining({ code: "invalid_provider" }));
  });
  it("refuses odd model names", () => {
    expect(() => localAiConfig({ provider: "openai", apiKey: "k", model: "bad model name" })).toThrow(expect.objectContaining({ code: "invalid_model" }));
  });
});

describe("what the saved model is routed for", () => {
  it("includes attached pictures, and model names with a tilde", async () => {
    await saveLocalAiProvider({ noTrainingConfirmed: true, provider: "compatible", baseUrl: "https://example.test/v1", apiKey: "k", model: "~claude-opus-latest" }, db, passes);
    const candidates = planLlmCandidates(await snapshot(), "chat", undefined, ["json", "image"]);
    expect(candidates.map((c) => c.model.model_key)).toEqual(["~claude-opus-latest"]);
  });
});

it("keeps remote AI disabled until the destination's no-training terms are confirmed", async () => {
  const input = {provider: "compatible", baseUrl: "https://example.test/v1", apiKey: "test-key", model: "sample"};
  await expect(saveLocalAiProvider(input, db, passes)).rejects.toMatchObject({code: "privacy_confirmation"});
  await saveLocalAiProvider({...input, noTrainingConfirmed: true}, db, passes);
  await expect(saveLocalAiProvider({...input, baseUrl:"https://other.example/v1"}, db, passes)).rejects.toMatchObject({code: "privacy_confirmation"});
  const { encryptSecret } = await import("./secret-crypto");
  const legacy = encryptSecret(JSON.stringify({...input, protocol: "openai"}));
  await database.pg.query("update public.local_ai_credentials set encrypted_config=$1", [legacy]);
  expect(await localAiTarget(db)).toBeNull();
  expect(await readLocalAiStatus(db)).toMatchObject({configured:true, noTrainingConfirmed:false});
});

it("needs no confirmation for a provider whose API terms rule training out, and asks for one whose terms don't", async () => {
  // OpenAI's terms rule training out (website/ai-recommendations.json); DeepSeek's don't.
  const status = await saveLocalAiProvider({ provider: "openai", apiKey: "sk-terms", model: "gpt-6-luna" }, db, passes);
  expect(status).toMatchObject({ configured: true, noTrainingConfirmed: true });
  expect(await localAiTarget(db)).not.toBeNull();
  await expect(saveLocalAiProvider({ provider: "deepseek", apiKey: "sk-ds", model: "deepseek-flash" }, db, passes)).rejects.toMatchObject({ code: "privacy_confirmation" });
  await expect(saveLocalAiProvider({ provider: "google", apiKey: "g", model: "gemini-3.5-flash-lite" }, db, passes)).rejects.toMatchObject({ code: "privacy_confirmation" });
  // The terms alone stand for the confirmation: none is stored for later.
  const { decryptSecret } = await import("./secret-crypto");
  const row = (await database.pg.query<{ encrypted_config: string }>("select encrypted_config from public.local_ai_credentials")).rows[0]!;
  expect(JSON.parse(decryptSecret(row.encrypted_config)).noTrainingConfirmed).toBeUndefined();
});

describe("mail triage on your own provider", () => {
  const workers = async () => (await database.pg.query<{ id: string; enabled: boolean; traffic_share: number; llm_model_id: string | null; model: string }>(
    "select id, enabled, traffic_share, llm_model_id, model from public.email_triage_worker_profiles order by id")).rows;
  const triageModel = async () => (await database.pg.query<{ id: string; model_key: string }>(
    "select m.id, m.model_key from public.llm_workflow_routes r join public.llm_models m on m.id = r.model_ids[1] where r.workflow = 'triage_email_event'")).rows[0];
  // Jobs need a message and an account; only the queue matters here, so the rows go in without those checks.
  async function waitingJob(owner: string | null) {
    await database.pg.exec("set session_replication_role = replica");
    try {
      const { rows } = await database.pg.query<{ id: string }>(
        "insert into public.email_triage_jobs (user_id, message_id, status, worker_profile_id, last_error) values (gen_random_uuid(), gen_random_uuid(), 'pending', $1, 'LLM_BLOCKED: no_compatible_model') returning id",
        [owner]);
      return rows[0].id;
    } finally {
      await database.pg.exec("set session_replication_role = origin");
    }
  }
  // As a new install has them: the hosted service's rows, MiniMax switched on.
  beforeEach(async () => {
    await database.pg.exec(`set session_replication_role = replica;
      delete from public.email_triage_job_worker_events; delete from public.email_triage_jobs;
      delete from public.email_triage_worker_profiles where id = '${LOCAL_TRIAGE_WORKER_ID}';
      update public.email_triage_worker_profiles set enabled = (id = 'minimax-primary'), traffic_share = case when id = 'minimax-primary' then 95 else 5 end;
      set session_replication_role = origin;`);
  });

  it("gives triage a worker on the saved model, switches the hosted ones off and hands it the waiting mail", async () => {
    expect((await workers()).filter((w) => w.enabled).map((w) => w.id)).toEqual(["minimax-primary"]);
    const unowned = await waitingJob(null);
    const hosted = await waitingJob("minimax-primary");

    await saveLocalAiProvider({ provider: "openai", apiKey: "sk-triage", model: "gpt-6-luna" }, db, passes);

    const model = await triageModel();
    expect(model.model_key).toBe("gpt-6-luna");
    const rows = await workers();
    expect(rows.filter((w) => w.enabled)).toEqual([
      { id: LOCAL_TRIAGE_WORKER_ID, enabled: true, traffic_share: 100, llm_model_id: model.id, model: "openai/gpt-6-luna" },
    ]);
    expect(rows.filter((w) => w.id !== LOCAL_TRIAGE_WORKER_ID).every((w) => w.traffic_share === 0)).toBe(true);
    const jobs = (await database.pg.query<{ id: string; worker_profile_id: string; last_error: string | null }>(
      "select id, worker_profile_id, last_error from public.email_triage_jobs where id = any($1)", [[unowned, hosted]])).rows;
    expect(jobs).toHaveLength(2);
    expect(jobs.every((job) => job.worker_profile_id === LOCAL_TRIAGE_WORKER_ID && job.last_error === null)).toBe(true);

    // The triage pass's own claim now finds work for this worker.
    const { getEnabledEmailTriageWorkerProfiles } = await import("./email-triage-runtime-settings");
    expect((await getEnabledEmailTriageWorkerProfiles(db)).map((w) => w.id)).toEqual([LOCAL_TRIAGE_WORKER_ID]);
  });

  it("releases mail that waited while the provider was down once the routine health check finds it ready", async () => {
    await saveLocalAiProvider({ provider: "openai", apiKey: "sk-triage", model: "gpt-6-luna" }, db, passes);
    const job = await waitingJob(LOCAL_TRIAGE_WORKER_ID);
    await database.pg.query("update public.email_triage_jobs set run_after = now() + interval '1 hour' where id = $1", [job]);
    const { refreshLlmHealthIfDue } = await import("./llm-admin-store");
    await refreshLlmHealthIfDue();
    const { rows } = await database.pg.query<{ last_error: string | null; due: boolean }>(
      "select last_error, run_after <= now() as due from public.email_triage_jobs where id = $1", [job]);
    expect(rows[0]).toEqual({ last_error: null, due: true });
  });

  it("follows a new model, repairs an install saved before it existed, and stops when the provider is removed", async () => {
    await saveLocalAiProvider({ provider: "openai", apiKey: "sk-triage", model: "gpt-6-luna" }, db, passes);
    await saveLocalAiProvider({ provider: "openai", model: "gpt-other" }, db, passes);
    expect((await workers()).find((w) => w.id === LOCAL_TRIAGE_WORKER_ID)).toMatchObject({ enabled: true, model: "openai/gpt-other" });

    // An older install: the hosted worker is back on and owns new mail.
    await database.pg.exec("update public.email_triage_worker_profiles set enabled = (id = 'minimax-primary'), traffic_share = case when id = 'minimax-primary' then 100 else 0 end");
    await waitingJob("minimax-primary");
    expect(await syncLocalTriageWorker(db)).toEqual({ changed: true, moved: 1 });
    expect(await syncLocalTriageWorker(db)).toEqual({ changed: false, moved: 0 });

    await removeLocalAiProvider(db);
    expect((await workers()).filter((w) => w.enabled)).toEqual([]);
  });
});
