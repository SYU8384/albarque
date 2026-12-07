import type { BootstrapAnswers } from "@/lib/types";

export function resolveBootstrapAgentName(answers?: BootstrapAnswers) {
  if (answers?.agentName === "custom" && answers.agentNameCustom?.trim()) {
    return answers.agentNameCustom.trim();
  }

  return answers?.agentName?.trim() || "Manager";
}
