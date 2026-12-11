import { describe, expect, it } from "vitest";
import { forgetPendingWritesUnlessOwnedBy, lastAdded, pendingBatches } from "./pending-writes";

describe("pending extension writes", () => {
  it("keep their items for the same account and drop them when another account (or none) signs in", () => {
    forgetPendingWritesUnlessOwnedBy("a");
    pendingBatches.set("nutrition:quick", { key: "k", id: "batch-1234", items: [{ item: "Oats" }], problem: null });
    lastAdded.set("nutrition:water", { id: "r1", amount: 250 });
    forgetPendingWritesUnlessOwnedBy("a");
    expect(pendingBatches.size).toBe(1);
    forgetPendingWritesUnlessOwnedBy("b");
    expect(pendingBatches.size).toBe(0);
    expect(lastAdded.size).toBe(0);
    pendingBatches.set("nutrition:quick", { key: "k", id: "batch-5678", items: [], problem: null });
    forgetPendingWritesUnlessOwnedBy(null);
    expect(pendingBatches.size).toBe(0);
  });
});
