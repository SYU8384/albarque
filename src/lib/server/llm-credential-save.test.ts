import { expect, it, vi } from "vitest";
import type { LlmSnapshot } from "@/lib/llm-admin";
import type { LlmAdminCommand } from "./llm-admin-store";
import { verifySavedLlmCredential } from "./llm-credential-save";

function fixture() {
  const snapshot: LlmSnapshot = {
    connections: [{ id: "c", name: "Provider", provider: "provider", account_scope: "account", enabled: true,
      runtime_ref: "runtime", desired_version: 2, applied_version: 1, health: "working", checked_at: null,
      last_success_at: null, error_code: null, max_concurrency: 5 }],
    models: [{ id: "m", connection_id: "c", model_key: "model", name: "Model", capabilities: ["text", "json", "tools"],
      enabled: true, verified_at: new Date().toISOString(), verified_version: 1 }],
    routes: [{ workflow: "chat", model_ids: ["m"], version: 3 }], checks: [], activity: [], operations: [], blockedJobs: 0,
  };
  const command = vi.fn(async (input: LlmAdminCommand): Promise<LlmSnapshot> => {
    if (input.action === "model") snapshot.models.push({ id: "new-model", connection_id: "c", model_key: input.modelKey!,
      name: "New model", capabilities: ["text"], enabled: false, verified_at: null });
    if (input.action === "test") snapshot.checks!.push({ model_id: input.modelId!, version: 2, valid: true,
      capabilities: ["text", "json", "tools"], checked_at: new Date().toISOString() });
    if (input.action === "activate") { snapshot.connections[0].applied_version = 2; snapshot.connections[0].enabled = true; }
    return snapshot;
  });
  const inventory = vi.fn(async () => ({ defaultModel: "provider/default", connections: [], providers: [{ id: "provider", name: "Provider",
    models: [{ id: "other", name: "Other", capabilities: ["text"] }, { id: "default", name: "Default", capabilities: ["text"] }] }] }));
  return { snapshot, command, inventory };
}

it("tests a replacement and activates it in one server operation without changing routes", async () => {
  const f = fixture();
  const result = await verifySavedLlmCredential("c", f.snapshot, f);
  expect(f.command.mock.calls.map(([x]) => x.action)).toEqual(["test", "activate"]);
  expect(f.command).toHaveBeenNthCalledWith(1, { action: "test", connectionId: "c", expectedVersion: 2, modelId: "m" });
  expect(result.connections[0].applied_version).toBe(2);
  expect(result.routes).toEqual([{ workflow: "chat", model_ids: ["m"], version: 3 }]);
});
it("automatically registers and tests the provider default for a new connection", async () => {
  const f = fixture(); f.snapshot.models = []; f.snapshot.connections[0].enabled = false;
  await verifySavedLlmCredential("c", f.snapshot, f);
  expect(f.command.mock.calls.map(([x]) => x.action)).toEqual(["model", "test", "activate"]);
  expect(f.command.mock.calls[0][0].modelKey).toBe("default");
});
it("tests every previously active model before activation can disable untested models", async () => {
  const f = fixture(); f.snapshot.models.push({ ...f.snapshot.models[0], id: "second", model_key: "second" });
  await verifySavedLlmCredential("c", f.snapshot, f);
  expect(f.command.mock.calls.map(([x]) => [x.action, x.modelId])).toEqual([["test", "m"], ["test", "second"], ["activate", undefined]]);
});
it("a failed test preserves the applied credential and redacts provider errors", async () => {
  const f = fixture(); f.command.mockRejectedValue(new Error("authentication error synthetic-secret"));
  await expect(verifySavedLlmCredential("c", f.snapshot, f)).rejects.toMatchObject({ connectionId: "c", message: expect.not.stringContaining("synthetic-secret") });
  expect(f.command).toHaveBeenCalledTimes(1);
  expect(f.snapshot.connections[0]).toMatchObject({ enabled: true, applied_version: 1 });
});
it("does not activate merely because the test endpoint returned successfully", async () => {
  const f = fixture(); f.command.mockResolvedValue(f.snapshot);
  await expect(verifySavedLlmCredential("c", f.snapshot, f)).rejects.toThrow("verification failed");
  expect(f.command).toHaveBeenCalledTimes(1);
});
it("rejects an old-version test result", async () => {
  const f = fixture(); f.snapshot.checks = [{ model_id: "m", version: 1, valid: true, capabilities: ["text", "json", "tools"], checked_at: new Date().toISOString() }];
  f.command.mockResolvedValue(f.snapshot);
  await expect(verifySavedLlmCredential("c", f.snapshot, f)).rejects.toThrow("verification failed");
});
it("preserves the active revision if a required capability is missing", async () => {
  const f = fixture(); f.snapshot.models[0].capabilities.push("image");
  await expect(verifySavedLlmCredential("c", f.snapshot, f)).rejects.toThrow("verification failed");
  expect(f.snapshot.connections[0].applied_version).toBe(1);
  expect(f.command).toHaveBeenCalledTimes(1);
});
it("fails without activation when no installed model is available", async () => {
  const f = fixture(); f.snapshot.models = []; f.inventory.mockResolvedValue({ defaultModel: "", connections: [], providers: [] });
  await expect(verifySavedLlmCredential("c", f.snapshot, f)).rejects.toThrow("verification failed");
  expect(f.command).not.toHaveBeenCalled();
});
it("does not retry uncertain activation or silently use a changed configuration", async () => {
  const f = fixture(); const normal = f.command.getMockImplementation()!;
  f.command.mockImplementation(async (input) => { if (input.action === "activate") throw new Error("stale or uncertain"); return normal(input); });
  await expect(verifySavedLlmCredential("c", f.snapshot, f)).rejects.toMatchObject({ confirmationPending: true, message: expect.stringContaining("could not be confirmed") });
  expect(f.command.mock.calls.map(([x]) => x.action)).toEqual(["test", "activate"]);
});

it("verifies the chosen model and all existing active models before activating a replacement", async () => {
  const f = fixture();
  await verifySavedLlmCredential("c", f.snapshot, { ...f, modelKey: "chosen" });
  expect(f.command.mock.calls.map(([x]) => [x.action, x.modelKey ?? x.modelId])).toEqual([
    ["model", "chosen"], ["test", "m"], ["test", "new-model"], ["activate", undefined],
  ]);
});
it("registers the latest installed model instead of a stale configured default", async () => {
  const f = fixture(); f.snapshot.models = [];
  f.inventory.mockResolvedValue({ defaultModel: "provider/model-v1", connections: [], providers: [{ id: "provider", name: "Provider",
    models: [{ id: "model-v1", name: "Older", capabilities: ["text"] }, { id: "model-v2", name: "Latest", capabilities: ["text"] }] }] });
  await verifySavedLlmCredential("c", f.snapshot, f);
  expect(f.command.mock.calls[0][0]).toMatchObject({ action: "model", modelKey: "model-v2" });
});