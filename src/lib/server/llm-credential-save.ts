import { latestSupportedTextModel } from "@/lib/llm-model-defaults";
import type { LlmSnapshot } from "@/lib/llm-admin";
import type { LlmAdminCommand } from "./llm-admin-store";
import type { GatewayLlmInventory } from "./llm-gateway";

export class LlmCredentialSaveError extends Error {
  constructor(public connectionId: string, public confirmationPending = false) {
    super(confirmationPending
      ? "Activation could not be confirmed. Refresh connection status before retrying."
      : "Credential verification failed. The new credential was not activated; any previously working credential remains active. Check the key and try saving again.");
  }
}

type Dependencies = {
  modelKey?: string;
  command: (input: LlmAdminCommand) => Promise<LlmSnapshot>;
  inventory: () => Promise<GatewayLlmInventory>;
};

/** Staged credentials never receive traffic until every previously active model passes. */
export async function verifySavedLlmCredential(
  connectionId: string,
  snapshot: LlmSnapshot,
  dependencies: Dependencies,
): Promise<LlmSnapshot> {
  const connection = snapshot.connections.find((c) => c.id === connectionId);
  if (!connection) throw new LlmCredentialSaveError(connectionId);
  const version = connection.desired_version;
  const common = { connectionId, expectedVersion: version };
  try {
    let models = snapshot.models.filter((m) => m.connection_id === connectionId);
    const active = models.filter((m) => m.enabled && m.verified_at);
    if (dependencies.modelKey && !models.some((m) => m.model_key === dependencies.modelKey)) {
      snapshot = await dependencies.command({ action: "model", ...common, modelKey: dependencies.modelKey });
      models = snapshot.models.filter((m) => m.connection_id === connectionId);
    }
    const selectedModel = dependencies.modelKey ? models.find((m) => m.model_key === dependencies.modelKey) : undefined;
    if (dependencies.modelKey && !selectedModel) throw new Error("Selected model is unavailable");
    if (active.length || selectedModel) {
      models = [...active, ...(selectedModel && !active.some((m) => m.id === selectedModel.id) ? [selectedModel] : [])];
    } else if (models.length) {
      models = models.slice(0, 1);
    } else {
      const inventory = await dependencies.inventory();
      const supported = inventory.providers.find((p) => p.id === connection.provider)?.models ?? [];
      const defaultKey = inventory.defaultModel?.startsWith(connection.provider + "/")
        ? inventory.defaultModel.slice(connection.provider.length + 1) : undefined;
      const selected = latestSupportedTextModel(supported, defaultKey);
      if (!selected) throw new Error("No supported model");
      snapshot = await dependencies.command({ action: "model", ...common, modelKey: selected.id });
      models = snapshot.models.filter((m) => m.connection_id === connectionId && m.model_key === selected.id);
    }
    if (!models.length) throw new Error("No registered model");
    const started = Date.now();
    for (const model of models) {
      // Leave time for one bounded 90-second test and activation within the API budget.
      if (Date.now() - started > 180_000) throw new Error("Verification budget exhausted");
      snapshot = await dependencies.command({ action: "test", ...common, modelId: model.id });
      const check = snapshot.checks?.find((c) => c.model_id === model.id && c.version === version && c.valid);
      if (!check) throw new Error("Test did not establish valid output");
      // Do not silently remove capabilities used by the existing active model.
      if (active.some((m) => m.id === model.id) && model.capabilities.some((cap) => !check.capabilities.includes(cap)))
        throw new Error("Required model capability was not verified");
    }

  } catch {
    // Raw provider exceptions can contain credentials. Keep browser errors fixed and safe.
    throw new LlmCredentialSaveError(connectionId);
  }
  try {
    const activated = await dependencies.command({ action: "activate", ...common });
    if (!activated.connections.some((c) => c.id === connectionId && c.enabled && c.applied_version === version))
      throw new Error("Activation not confirmed");
    return activated;
  } catch {
    // An uncertain activation may have committed. Never replay it or claim the old revision is active.
    throw new LlmCredentialSaveError(connectionId, true);
  }
}
