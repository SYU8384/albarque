export type AiCapabilities = {
  accessStartedAt?: string;
  permitted: boolean;
  runtimeAvailable: boolean;
  workflowReady?: boolean;
  available: boolean;
  /** trial_limit_reached: a new-account trial has used its AI token allowance before the trial ended. */
  reason: "available" | "upgrade_required" | "trial_limit_reached" | "runtime_unavailable";
  upgradeUrl?: string;
};
