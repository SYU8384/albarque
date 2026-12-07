/** Queue delivery retries and inference reservations are separate. Never reset inference accounting. */
export function updatesRecovery(message: string, attempts: number, createdAt?: string, now = Date.now()) {
  const admitted = createdAt ? Date.parse(createdAt) : now;
  const expired = Number.isFinite(admitted) && now - admitted >= 24 * 60 * 60 * 1000;
  const exhausted = message === "LLM_BLOCKED: automatic_exhausted";
  const uncertain = message.startsWith("LLM_UNCERTAIN:");
  // A provider timeout can follow paid admission; only proven preflight blocks defer.
  const deferred = !expired && /^LLM_BLOCKED: (?:automatic_(?:paused|busy|blocked)|no_compatible_model|account_concurrency_limit|capacity_check_unavailable|capacity_wait|capacity_request_too_large|connection_resolution_unavailable|runtime_setup_required)$/.test(message);
  return { terminal: expired || exhausted || uncertain || (!deferred && attempts >= 4), deferred,
    attempts: deferred ? Math.max(0, attempts - 1) : attempts,
    runAfter: new Date(now + (deferred ? 15 * 60000 : 60000 * 2 ** Math.min(attempts, 6))).toISOString() };
}
