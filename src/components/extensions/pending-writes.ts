/**
 * Writes that must outlive a view's reload (a meal batch that may have been partly saved, the last
 * water entry to undo). They belong to the account that made them, so they are dropped as soon as a
 * different account (or none) is signed in, and never sent under another account's session.
 */
export const pendingBatches = new Map<string, { key: string; id: string; items: Record<string, unknown>[]; problem: string | null }>();
export const lastAdded = new Map<string, { id: string; amount: number }>();

let owner: string | null | undefined;

/** Call whenever the signed-in account is known or changes; anything kept for another account is dropped. */
export function forgetPendingWritesUnlessOwnedBy(userId: string | null | undefined) {
  if (owner !== undefined && owner !== (userId ?? null)) {
    pendingBatches.clear();
    lastAdded.clear();
  }
  owner = userId ?? null;
}
