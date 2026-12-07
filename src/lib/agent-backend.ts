/** Which agent runtime serves AI work. */
export type AgentBackend = "native" | "openclaw";

/**
 * The one reading of ALBARQUE_AGENT_RUNTIME. Unset means native, the runtime
 * that calls models directly; "openclaw" sends work through the OpenClaw
 * gateway. Any other value is a configuration error.
 */
export function agentBackend(env: { ALBARQUE_AGENT_RUNTIME?: string } = process.env as { ALBARQUE_AGENT_RUNTIME?: string }): AgentBackend {
  const value = env.ALBARQUE_AGENT_RUNTIME?.trim() || "native";
  if (value === "native" || value === "openclaw") return value;
  throw new Error("AGENT_RUNTIME_CONFIGURATION_INVALID");
}
