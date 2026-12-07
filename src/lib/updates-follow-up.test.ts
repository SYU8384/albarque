import { describe, expect, it } from "vitest";
import { followUpQuotes, gateUpdateFollowUp, supportedUpdateFollowUp } from "./updates-follow-up";
import { hideHistoricalFollowUp } from "./update-message";
import type { ChatMessage } from "./types";

const nextStep = "Ask the office to confirm it received the revised file.";
const now = Date.parse("2026-11-11T07:36:00+09:00");

describe("Update follow-up recommendations", () => {
  it("waits after sending, even when the old deadline passed and receipt is unknown", () => {
    expect(gateUpdateFollowUp({ nextStep, replyAppropriate: true }, true, [
      "The submission deadline was November 10 at 10:00.",
    ], now)).toEqual({ nextStep: "", replyAppropriate: false });
    expect(gateUpdateFollowUp({ nextStep: "Review your interview notes.", nextStepKind: "other" },
      true, [], now).nextStep).toBe("Review your interview notes.");
  });

  it("keeps an exact delivery failure and rejects unsupported or expired deadlines", () => {
    const quote = "Your message could not be delivered to the office.";
    const failure = { reason: "delivery_failure", quote } as const;
    expect(gateUpdateFollowUp({ nextStep, followUp: failure }, true, [quote], now).nextStep).toBe(nextStep);
    expect(gateUpdateFollowUp({ nextStep, followUp: failure }, true, ["An unrelated message"], now).nextStep).toBe("");
    const deadline = { reason: "deadline", quote: "Reply by November 11 at 16:00 or your interview slot will be released.",
      actionBy: "2026-11-11T16:00:00+09:00" } as const;
    expect(supportedUpdateFollowUp(deadline, [deadline.quote], now)).toBe(true);
    expect(supportedUpdateFollowUp(deadline, [deadline.quote], now + 24 * 60 * 60 * 1000)).toBe(false);
  });

  it("requires a new request after the send and an explicit deadline for timed advice", () => {
    const quote = "Please confirm that you can provide a report.";
    const followUp = { reason: "request", quote } as const;
    const old = { quote, direction: "incoming", at: "2026-11-10T12:00:00+09:00" };
    const fresh = { ...old, at: "2026-11-11T08:00:00+09:00" };
    expect(followUpQuotes(followUp, [old, { ...fresh, direction: "outgoing" }], now)).toEqual([]);
    expect(followUpQuotes(followUp, [old, fresh], now)).toEqual([quote]);
    expect(supportedUpdateFollowUp({ reason: "deadline", quote: "We have 3 candidates.",
      actionBy: "2026-11-11T16:00:00+09:00" }, ["We have 3 candidates."], now)).toBe(false);
  });

  it("hides a legacy confirmation chase only when the newer cited source is the user's send", () => {
    const message: ChatMessage = { id: "update", role: "assistant", body: "You sent the revised report.",
      updateFinding: { id: "finding", urgent: false, summary: "You sent the revised report.",
        significance: "", nextStep, sources: [
          { type: "email", id: "reminder", version: "1", title: "Report", body: "received_at: 2026-11-10T02:00:00Z\ndirection: incoming\nYour report is still missing.", quotes: ["Your report is still missing."], links: [] },
          { type: "email", id: "sent", version: "1", title: "Re: Report", body: "received_at: 2026-11-10T22:00:00Z\ndirection: outgoing\nHere is the revised report.", quotes: ["Here is the revised report."], links: [] },
        ] } };
    expect(hideHistoricalFollowUp(message, [])).toBe(true);
    message.updateFinding!.sources[0].supportsFollowUp = true;
    expect(hideHistoricalFollowUp(message, [])).toBe(false);
  });
});
