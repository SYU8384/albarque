import type { SupabaseClient } from "@supabase/supabase-js";
import { probeProductRuntimeHealth, type ProductRuntimeHealth } from "./product-runtime-health";
import { createSupabaseAdmin } from "./supabase-admin";

const preparingMessage = "Opportunity Scout is preparing research. Try again shortly.";

export type OpportunityScoutAvailability =
  | { ready: true; status: "ready" }
  | { ready: false; status: "preparing"; message: string };

type OpportunityScoutAvailabilityDependencies = {
  db?: Pick<SupabaseClient, "from">;
  probeGateway?: () => Promise<ProductRuntimeHealth>;
};

class OpportunityScoutUnavailableError extends Error {
  constructor(message = preparingMessage) {
    super(message);
    this.name = "OpportunityScoutUnavailableError";
  }
}

export async function getOpportunityScoutAvailability(
  dependencies: OpportunityScoutAvailabilityDependencies = {},
): Promise<OpportunityScoutAvailability> {
  try {
    const db = dependencies.db ?? createSupabaseAdmin();
    const probeGateway = dependencies.probeGateway ?? probeProductRuntimeHealth;
    const [schemaReady, gateway] = await Promise.all([hasOutreachSchema(db), probeGateway()]);
    if (schemaReady && gateway.status === "ok") return { ready: true, status: "ready" };
  } catch {
    // Availability is intentionally opaque: do not expose database or gateway details to browsers.
  }
  return { ready: false, status: "preparing", message: preparingMessage };
}

export async function requireOpportunityScoutAvailability() {
  const availability = await getOpportunityScoutAvailability();
  if (!availability.ready) throw new OpportunityScoutUnavailableError(availability.message);
  return availability;
}

async function hasOutreachSchema(db: Pick<SupabaseClient, "from">) {
  try {
    const { error } = await db.from("outreach_briefs").select("id", { head: true }).limit(1);
    return !error;
  } catch {
    return false;
  }
}

export function opportunityScoutApiError(error: unknown) {
  if (error instanceof OpportunityScoutUnavailableError) {
    return { status: 503, body: { error: error.message, status: "preparing" } };
  }
  return undefined;
}
