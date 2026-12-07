import { describe, expect, it } from "vitest";
import { inboxTriageCases } from "../../tests/fixtures/inbox-triage-cases";
import {
  currentTriageEvidence, parseTriageAssessment, resolveEvidenceTriage,
  type TriageAssessment, type TriageEvidencePacket, type TriageEvidenceSource,
} from "./email-triage-evidence";
import type { AgentEmailTriageResult } from "./types";

const model: AgentEmailTriageResult = {
  queue: "fyi", priority: "low", disposition: "archived", flags: [],
  topicSlugs: [], customLabelSlugs: ["example"], reason: "Grounded reason",
  summary: "Short summary", suggestedAction: "Read the message",
};

function packet(text: string, extra: TriageEvidenceSource[] = [], coverage?: Partial<TriageEvidencePacket["coverage"]>): TriageEvidencePacket {
  const current = currentTriageEvidence({ subject: "Example", text });
  return {
    sources: [...current.sources, ...extra],
    coverage: { current: current.coverage, conversation: "complete", attachments: "complete", related: "checked", ...coverage },
  };
}

describe("evidence-backed triage policy with supplied semantic assessments", () => {
  it.each(inboxTriageCases)("%s", (_name, quote, relationship, consequence, next, resolution, urgency, queue, priority) => {
    const assessment = parseTriageAssessment({ relationship, consequence, next, resolution, urgency, confidence: .97, evidence: [{ sourceId: "current", quote }] });
    expect(assessment).toBeDefined();
    expect(resolveEvidenceTriage({ ...model, assessment }, packet(quote))).toMatchObject({
      queue, priority, disposition: "inbox", customLabelSlugs: ["example"],
    });
  });

  const request = "Send the corrected attendance record by Monday.";
  const obligation: TriageAssessment = {
    relationship: "directed", consequence: "material", next: "act",
    resolution: "open", urgency: "high", confidence: .97, evidence: [{ sourceId: "current", quote: request }],
  };
  const result = (input: TriageEvidencePacket, overrides: Partial<TriageAssessment> = {}) =>
    resolveEvidenceTriage({ ...model, assessment: { ...obligation, ...overrides } }, input);

  it("rejects invented citations and low confidence", () => {
    expect(result(packet("Thanks for the update.")).queue).toBe("review");
    expect(result(packet(request), { confidence: .59 }).priority).toBe("medium");
  });

  it("raises urgency for a cited earlier deadline only while the linked action is open", () => {
    const continuation = "Please finish the outstanding access review.";
    const deadline = "The access review is due November 7.";
    const input = packet(continuation, [{ id: "earlier", kind: "thread", title: "Request", text: deadline }]);
    input.sources[0].receivedAt = "2026-11-07T10:00:00Z";
    const citeDeadline = { sourceId: "earlier", quote: deadline };
    const openDeadline = { date: "2026-11-07", deadline: citeDeadline, continuation: { sourceId: "current", quote: continuation } };
    const overrides = { urgency: "medium" as const, evidence: [openDeadline.continuation], openDeadlines: [openDeadline] };
    expect(result(input, overrides)).toMatchObject({ queue: "to_do", priority: "high" });
    expect(result(input, { ...overrides, evidence: [{ sourceId: "current", quote: "Unverifiable summary" }] }))
      .toMatchObject({ queue: "to_do", priority: "high" });
    expect(result(input, { ...overrides, resolution: "resolved" }).priority).toBe("medium");
    expect(result(input, { ...overrides, openDeadlines: [{ ...openDeadline, date: "2026-11-30" }] }).priority).toBe("medium");
    expect(result(input, { ...overrides, openDeadlines: [{ ...openDeadline, deadline: { ...citeDeadline, quote: "Invented deadline" } }] }).priority).toBe("medium");
    input.sources[1].kind = "related";
    expect(result(input, overrides).priority).toBe("medium");
  });

  it("keeps conditional advice out of Needs action and complete routine receipts in FYI", () => {
    expect(result(packet(request), { conditionalAction: true })).toMatchObject({ queue: "review", priority: "high" });
    expect(result(packet(request, [], { conversation: "partial" }), {
      consequence: "routine", conditionalAction: true, independentOfMissingContext: true,
    })).toMatchObject({ queue: "fyi", priority: "low" });
  });

  it("keeps a calendar commitment only when both cited passages belong to the triggering evidence", () => {
    const quote = "Your appointment is confirmed for November 12 at 11:00 JST.";
    const calendarCommitment = { title: "Appointment", startsAt: "2026-11-12T11:00:00+09:00", location: "",
      confirmation: { sourceId: "current", quote }, timing: { sourceId: "current", quote } };
    const assessment = { relationship: "commitment" as const, calendarCommitment };
    expect(result(packet(quote), assessment).assessment?.calendarCommitment).toEqual(calendarCommitment);
    expect(result(packet(quote), { ...assessment, calendarCommitment: { ...calendarCommitment,
      timing: { sourceId: "current", quote: "A made-up start time" },
    } }).assessment?.calendarCommitment).toBeUndefined();
  });

  describe("all-day placeholder calendar commitments", () => {
    const quote = "We're planning a joint seminar dinner for Friday, December 18.";
    const placeholder = { title: "Joint seminar dinner", startsAt: "2026-12-18", allDay: true as const, location: "",
      confirmation: { sourceId: "current", quote }, timing: { sourceId: "current", quote } };
    const kept = (overrides: Partial<TriageAssessment> = {}, commitment: object = placeholder) =>
      result(packet(quote), { relationship: "directed", confidence: .8, calendarCommitment: commitment as never, ...overrides }).assessment?.calendarCommitment;

    it("keeps a dated, untimed event for a directed email at moderate confidence", () => {
      expect(kept()).toEqual(placeholder);
      expect(kept({ relationship: "relevant" })).toEqual(placeholder);
    });
    it("rejects an unrelated email, low confidence and unmatched citations", () => {
      expect(kept({ relationship: "general" })).toBeUndefined();
      expect(kept({ confidence: .6 })).toBeUndefined();
      expect(kept({}, { ...placeholder, timing: { sourceId: "current", quote: "Some made-up date text" } })).toBeUndefined();
    });
    it("does not relax the bar for a timed event", () => {
      const timed = { ...placeholder, allDay: undefined, startsAt: "2026-12-18T19:00:00+09:00" };
      expect(kept({}, timed)).toBeUndefined();
    });
    it("parses only a real calendar date without a time or end", () => {
      const parsed = (calendarCommitment: object) => parseTriageAssessment({ relationship: "directed", consequence: "routine", next: "none", urgency: "low", resolution: "open", confidence: .8, evidence: [], calendarCommitment })?.calendarCommitment;
      expect(parsed(placeholder)).toEqual(placeholder);
      expect(parsed({ ...placeholder, startsAt: "2026-12-18T00:00:00+09:00" })).toBeUndefined();
      expect(parsed({ ...placeholder, startsAt: "2026-02-31" })).toBeUndefined();
      expect(parsed({ ...placeholder, endsAt: "2026-12-19" })).toBeUndefined();
    });
  });

  it("does not turn an already fulfilled request into a new obligation", () => {
    expect(result(packet(request), { resolution: "resolved" }).queue).toBe("review");
  });

  it("allows an accessible attachment to establish the obligation", () => {
    const input = packet("See the attached notice.", [{ id: "file", kind: "attachment", title: "Notice", text: request }]);
    expect(result(input, { evidence: [{ sourceId: "file", quote: request }] }).queue).toBe("to_do");
  });

  it("requires evidence of the pending exchange before marking Waiting", () => {
    const quote = "I will send you the corrected attendance record on Monday.";
    const older = "Can you correct my attendance record?";
    const input = packet(quote, [{ id: "older", kind: "thread", title: "Request", text: older, direction: "outgoing" }]);
    const current = { sourceId: "current", quote };
    expect(result(input, { next: "other", evidence: [current] }).queue).toBe("review");
    expect(result(input, { next: "other", evidence: [current, { sourceId: "older", quote: older }] }).queue).toBe("waiting");
  });

  it("requires a trigger in the current email or attachment even with linked records", () => {
    const input = packet("Our new newsletter.", [{ id: "related", kind: "related", title: "Old email", text: request }]);
    expect(result(input, { evidence: [{ sourceId: "related", quote: request }] }).queue).toBe("review");
  });

  it.each(["current", "conversation", "attachments"] as const)("keeps incomplete %s evidence in For review", (source) => {
    expect(result(packet(request, [], { [source]: "partial" }), { consequence: "routine", next: "none" }).queue).toBe("review");
  });

  it("honors a grounded direct obligation even when the model calls the consequence routine", () => {
    expect(result(packet(request), { consequence: "routine" })).toMatchObject({ queue: "to_do", priority: "high" });
    expect(result(packet(request), { consequence: "routine", relationship: "general" }).queue).toBe("review");
  });

  it("keeps a self-contained broadcast in FYI when unrelated history is incomplete", () => {
    const quote = "The public catalog is open to anyone who wants to browse.";
    const input = packet(quote, [], { conversation: "partial", attachments: "partial" });
    const routine = { relationship: "general", consequence: "routine", next: "none", resolution: "resolved",
      independentOfMissingContext: true, evidence: [{ sourceId: "current", quote }] } as const;
    expect(result(input, { ...routine, evidence: [...routine.evidence] }).queue).toBe("fyi");
    expect(result(input, { ...routine, evidence: [...routine.evidence], relationship: "directed" }).queue).toBe("fyi");
    const truncated = { ...input, coverage: { ...input.coverage, current: "partial" as const } };
    expect(result(truncated, { ...routine, evidence: [...routine.evidence], relationship: "directed" }).queue).toBe("review");
    expect(result(input, { ...routine, evidence: [...routine.evidence], confidence: .87 }).queue).toBe("review");
  });

  it("keeps a clear routine broadcast in FYI when one body quote verifies", () => {
    const offer = "Members may enter our seasonal giveaway if interested.";
    const input = packet(offer, [], { current: "partial", conversation: "partial" });
    const routine = {
      relationship: "general", consequence: "routine", next: "none", resolution: "resolved",
      urgency: "low", independentOfMissingContext: true,
      evidence: [{ sourceId: "current", quote: offer }, { sourceId: "current", quote: "Optional member sweepstakes." }],
    } satisfies Partial<TriageAssessment>;
    expect(result(input, routine)).toMatchObject({
      queue: "fyi", priority: "low", reason: model.reason, evidence: [offer],
    });
    expect(result(input, { ...routine, consequence: "material" }).queue).toBe("review");
    expect(result(input, { ...routine, relationship: "commitment" }).queue).toBe("review");
    expect(result(input, { ...routine, independentOfMissingContext: false }).queue).toBe("review");
    expect(result(input, { ...routine, confidence: .89 }).queue).toBe("review");
    const titleOnly = { ...input, sources: [{ ...input.sources[0], title: offer, text: "Read more in the attachment." }] };
    expect(result(titleOnly, routine).queue).toBe("review");
  });

  it("uses numbered body evidence for a routine digest without a copied quote", () => {
    const notice = "Your saved search has new matches to browse whenever you like.";
    const input = packet(notice, [], { conversation: "partial" });
    const routine = {
      relationship: "relevant", consequence: "routine", next: "none", resolution: "resolved",
      urgency: "low", confidence: .96, independentOfMissingContext: true, routineEvidenceExcerpt: 0, evidence: [],
    } satisfies Partial<TriageAssessment>;
    expect(parseTriageAssessment({ ...obligation, ...routine })).toBeDefined();
    expect(parseTriageAssessment({ ...obligation, ...routine, routineEvidenceExcerpt: -1 })).toBeUndefined();
    expect(result(input, routine)).toMatchObject({ queue: "fyi", priority: "low", evidence: [notice] });
    const receipt = "We received your payment. No further action is required.";
    expect(result(packet(receipt, [], { conversation: "partial" }), { ...routine, relationship: "directed" }))
      .toMatchObject({ queue: "fyi", priority: "low", evidence: [receipt] });
    expect(result(input, { ...routine, routineEvidenceExcerpt: 1 }).queue).toBe("review");
    expect(result(input, { ...routine, relationship: "directed", next: "act", resolution: "open" }).queue).toBe("review");
    expect(result({ ...input, coverage: { ...input.coverage, current: "partial" } }, routine).queue).toBe("review");
  });

  it("handles an HTML-only obligation and excludes older quoted HTML", () => {
    const current = currentTriageEvidence({
      subject: "Correction", text: "", html: "<p>" + request + "</p><blockquote><p>Nothing to do.</p></blockquote>",
    });
    expect(current.sources[0].text).toBe(request);
    expect(result({ ...packet(""), sources: current.sources }).queue).toBe("to_do");
  });

  it("retains different information in plain and HTML MIME alternatives", () => {
    const current = currentTriageEvidence({ subject: "Correction", text: "See the web version.", html: "<p>" + request + "</p>" });
    expect(current.sources[0].text).toContain(request);
    expect(current.sources[0].text).toContain("See the web version.");
  });

  it("preserves evidence from the middle of a long message within a bounded payload", () => {
    const quote = "Required: confirm the new appointment by 17:30 on 2026-11-12.";
    const current = currentTriageEvidence({ subject: "Schedule", text: "Intro ".repeat(650) + quote + " End ".repeat(900) });
    expect(current.coverage).toBe("partial");
    expect(current.sources[0].text).toContain(quote);
    expect(current.sources[0].text.length).toBeLessThanOrEqual(6000);
  });

  it("treats a missing body as unavailable evidence", () => {
    expect(packet("").coverage.current).toBe("unavailable");
    expect(result(packet("")).queue).toBe("review");
  });

  it("rejects malformed assessments before the resolver", () => {
    expect(parseTriageAssessment({ ...obligation, confidence: 95 })).toBeUndefined();
    expect(parseTriageAssessment({ ...obligation, next: "send" })).toBeUndefined();
    expect(parseTriageAssessment({ ...obligation, evidence: [null] })).toBeUndefined();
  });
});
