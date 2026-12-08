import { describe, expect, it, vi } from "vitest";
import { announceChange, changeEventName, onChange, type ChangeKind } from "./change-events";
import { contextualReviewChangedEvent, notifyContextualReviewChanged } from "./contextual-review-events";

const kinds = Object.keys(changeEventName) as ChangeKind[];

describe("announcing and subscribing to a change", () => {
  it.each(kinds)("reaches a subscriber to %s, and only that one", kind => {
    const heard = vi.fn(), others = vi.fn();
    const stop = onChange(kind, heard);
    const stopOthers = onChange(kinds.filter(other => other !== kind), others);
    try {
      announceChange(kind);
      expect(heard).toHaveBeenCalledTimes(1);
      expect(others).not.toHaveBeenCalled();
    } finally { stop(); stopOthers(); }
  });

  it("keeps the event names the app already used, so listeners by name still work", () => {
    expect(changeEventName).toEqual({
      updates: "albarque:updates-changed",
      emailConversation: "email-conversation-changed",
      emailRead: "albarque:email-read-changed",
      followUps: "email-follow-ups-changed",
      review: "contextual-review-changed",
      calendarReviewResolved: "albarque:calendar-review-resolved",
      proposalResolved: "albarque:proposal-resolved",
      todayState: "albarque:today-state-changed",
    });
    const byName = vi.fn();
    window.addEventListener("albarque:updates-changed", byName);
    try { announceChange("updates"); expect(byName).toHaveBeenCalledTimes(1); }
    finally { window.removeEventListener("albarque:updates-changed", byName); }
  });

  it("carries a detail for the kinds that have one", () => {
    const heard = vi.fn();
    const stop = onChange("proposalResolved", event => heard((event as CustomEvent).detail));
    try {
      announceChange("proposalResolved", { id: "p1", status: "approved" });
      expect(heard).toHaveBeenCalledWith({ id: "p1", status: "approved" });
    } finally { stop(); }
  });

  it("subscribes to several kinds at once and unsubscribes them together", () => {
    const heard = vi.fn();
    const stop = onChange(["updates", "review"], heard);
    announceChange("updates"); announceChange("review"); announceChange("emailConversation");
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    announceChange("updates"); announceChange("review");
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("is what the contextual review notification uses", () => {
    expect(contextualReviewChangedEvent).toBe(changeEventName.review);
    const heard = vi.fn();
    const stop = onChange("review", event => heard((event as CustomEvent).detail));
    try {
      notifyContextualReviewChanged();
      notifyContextualReviewChanged({ source: "memory-panel", destination: "knowledge" });
      expect(heard).toHaveBeenNthCalledWith(1, undefined);
      expect(heard).toHaveBeenNthCalledWith(2, { source: "memory-panel", destination: "knowledge" });
    } finally { stop(); }
  });
});
