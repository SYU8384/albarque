import { describe, expect, it } from "vitest";
import type { EmailLabelWithCounts } from "@/lib/types";
import { countForLabel } from "./route-surfaces";

const hollin = {
  id: "label-hollin",
  slug: "hollin",
  name: "Hollin",
  kind: "custom",
  description: "",
  routingInstructions: "",
  counterexamples: "",
  applicationMode: "auto",
  status: "active",
  createdBy: "user",
  isPinned: true,
  isHidden: false,
  showInUnfilteredInbox: true,
  counts: {
    inbox: 97,
    unread: 2,
    actionableUnread: 2,
    done: 44,
    suggested: 0,
    views: { suggestions: 26, important: 29, waiting: 1, fyi: 41, done: 44, spam: 0, trash: 0 },
    unreadViews: { suggestions: 2, important: 0, waiting: 0, fyi: 0, done: 0, spam: 0, trash: 0 }
  }
} satisfies EmailLabelWithCounts;

describe("category unread badge count", () => {
  it("always shows Hollin's category-wide unread count, regardless of the selected workflow", () => {
    expect(Object.values(hollin.counts.views).reduce((total, count) => total + count, 0)).toBe(141);
    expect(countForLabel(hollin, [])).toBe(2);
    expect(countForLabel(hollin, ["suggestions"])).toBe(2);
    expect(countForLabel(hollin, ["fyi"])).toBe(2);
  });
});
