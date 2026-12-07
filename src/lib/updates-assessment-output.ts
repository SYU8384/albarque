import type { AgentResponsePayload } from "./types";

function stripNullFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNullFields);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry !== null) out[key] = stripNullFields(entry);
  }
  return out;
}

// Updates has a separate evidence validator. Only its inert workflows may
// normalize a direct assessment object into the runtime reply.
export function readUpdatesAssessmentOutput(text: string): AgentResponsePayload | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || !("decision" in value) ||
        (value.decision !== "skip" && value.decision !== "surface" && value.decision !== "resolved")) return undefined;
    if (["reply", "citations", "proposedMutations", "memoryWrites", "toolCalls"].some(key => Object.hasOwn(value, key))) return undefined;
    return { reply: JSON.stringify(stripNullFields(value)), citations: [], proposedMutations: [] };
  } catch {
    return undefined;
  }
}
