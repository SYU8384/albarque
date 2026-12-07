import { describe, expect, it } from "vitest";
import {
  mailStatusFor,
  normalizeProposedDisposition,
  normalizeStoredDisposition,
  normalizeTriageFlags,
  normalizeTriageQueue,
  patchForMailStatus,
  queuesForMailStatus,
  reviewStateWithJob,
} from "./triage-decision";

describe("Triage Decision vocabulary", () => {
  it("keeps the Agent-proposed tier free of Trash", () => {
    expect(normalizeProposedDisposition("trash")).toBeUndefined();
    expect(normalizeProposedDisposition("archived")).toBe("archived");
    expect(normalizeProposedDisposition("system_hidden")).toBe("system_hidden");
  });

  it("lets the stored tier hold Trash", () => {
    expect(normalizeStoredDisposition("trash")).toBe("trash");
    expect(normalizeStoredDisposition("bogus")).toBeUndefined();
  });

  it("validates queues strictly", () => {
    expect(normalizeTriageQueue("needs_reply")).toBe("needs_reply");
    expect(normalizeTriageQueue("unknown")).toBeUndefined();
    expect(normalizeTriageQueue(undefined)).toBeUndefined();
  });

  it("accepts only the four triage flags", () => {
    expect(normalizeTriageFlags(["risk", "marketing", "risk", "vip"])).toEqual(["risk", "vip"]);
    expect(normalizeTriageFlags(null)).toEqual([]);
  });
});

describe("Mail status derivation", () => {
  it("derives Suggestions from either reply or action queue", () => {
    expect(mailStatusFor({ queue: "needs_reply", disposition: "inbox" })).toBe("suggestions");
    expect(mailStatusFor({ queue: "to_do", disposition: "inbox" })).toBe("suggestions");
  });

  it("maps review to Important and passes waiting and fyi through", () => {
    expect(mailStatusFor({ queue: "review", disposition: "inbox" })).toBe("important");
    expect(mailStatusFor({ queue: "waiting", disposition: "inbox" })).toBe("waiting");
    expect(mailStatusFor({ queue: "fyi", disposition: "inbox" })).toBe("fyi");
  });

  it("lets disposition take precedence over queue", () => {
    expect(mailStatusFor({ queue: "needs_reply", disposition: "archived" })).toBe("done");
    expect(mailStatusFor({ queue: "fyi", disposition: "spam" })).toBe("spam");
    expect(mailStatusFor({ queue: "fyi", disposition: "trash" })).toBe("trash");
  });

  it("never reads priority", () => {
    expect(mailStatusFor({ queue: "fyi", disposition: "inbox" })).toBe("fyi");
  });
});

describe("reverse mapping", () => {
  it("names both queues behind Suggestions", () => {
    expect(queuesForMailStatus("suggestions")).toEqual(["needs_reply", "to_do"]);
    expect(queuesForMailStatus("important")).toEqual(["review"]);
    expect(queuesForMailStatus("done")).toEqual([]);
  });

  it("round-trips every Mail status through its patch", () => {
    for (const status of ["important", "waiting", "fyi", "done", "spam", "trash"] as const) {
      const patch = patchForMailStatus(status);
      expect(mailStatusFor({ queue: patch.queue ?? "fyi", disposition: patch.disposition ?? "inbox" })).toBe(status);
    }
    for (const queue of ["needs_reply", "to_do"] as const) {
      const patch = patchForMailStatus("suggestions", queue);
      expect(patch.queue).toBe(queue);
      expect(mailStatusFor({ queue, disposition: "inbox" })).toBe("suggestions");
    }
  });

  it("maps Important to the review queue", () => {
    expect(patchForMailStatus("important")).toEqual({ disposition: "inbox", queue: "review" });
  });

  it("archives Done and never sets a queue", () => {
    expect(patchForMailStatus("done")).toEqual({ disposition: "archived" });
  });
});

describe("review state", () => {
  it("keeps a user or rule decision over a job outcome", () => {
    const triage = { queue: "fyi", disposition: "inbox", reviewState: "edited" } as never;
    expect(reviewStateWithJob(triage, { status: "running", delayed: false, updatedAt: "2026-11-12T00:00:00Z" })).toBe("edited");
  });

  describe("an old delayed review that nothing will retry", () => {
    const now = Date.parse("2026-11-20T00:00:00Z");
    const day = 24 * 60 * 60 * 1000;
    const fallback = (updatedAt?: string) => ({ queue: "fyi", disposition: "inbox", reviewState: "delayed", ...(updatedAt ? { updatedAt } : {}) }) as never;
    const deadLettered = (updatedAt: string) => ({ status: "dead_lettered", delayed: true, updatedAt });

    it("shows the initial classification instead of a delayed mark", () => {
      expect(reviewStateWithJob(fallback("2026-09-12T00:00:00Z"), deadLettered("2026-09-12T00:00:00Z"), now)).toBe("initial");
    });

    it("keeps the delayed mark while the failure is recent", () => {
      expect(reviewStateWithJob(fallback("2026-11-19T00:00:00Z"), deadLettered("2026-11-19T00:00:00Z"), now)).toBe("delayed");
    });

    it("switches exactly after seven days, judged by the newest of the decision and the job", () => {
      const at = (ms: number) => new Date(now - ms).toISOString();
      expect(reviewStateWithJob(fallback(at(7 * day)), deadLettered(at(7 * day)), now)).toBe("delayed");
      expect(reviewStateWithJob(fallback(at(7 * day + 1)), deadLettered(at(7 * day + 1)), now)).toBe("initial");
      expect(reviewStateWithJob(fallback(at(30 * day)), deadLettered(at(2 * day)), now)).toBe("delayed");
      expect(reviewStateWithJob(fallback(at(2 * day)), deadLettered(at(30 * day)), now)).toBe("delayed");
    });

    it("also clears a stored delayed state when no job row remains", () => {
      expect(reviewStateWithJob(fallback("2026-09-12T00:00:00Z"), undefined, now)).toBe("initial");
      expect(reviewStateWithJob(fallback("2026-11-19T00:00:00Z"), undefined, now)).toBe("delayed");
    });

    it("keeps delayed for a review that is still queued or running, however old", () => {
      for (const status of ["pending", "running"]) {
        expect(reviewStateWithJob(fallback("2026-09-12T00:00:00Z"), { status, delayed: true, updatedAt: "2026-09-12T00:00:00Z" }, now)).toBe("delayed");
      }
    });

    it("never hides a delay it cannot date", () => {
      expect(reviewStateWithJob(fallback(), undefined, now)).toBe("delayed");
      expect(reviewStateWithJob(fallback("not a date"), deadLettered("also not a date"), now)).toBe("delayed");
    });

    it("leaves every other state untouched, however old", () => {
      for (const reviewState of ["initial", "pending", "completed", "rule", "organization_rule", "edited", "paused", "not_required"]) {
        const triage = { queue: "fyi", disposition: "inbox", reviewState, updatedAt: "2026-01-01T00:00:00Z" } as never;
        expect(reviewStateWithJob(triage, undefined, now)).toBe(reviewState);
      }
    });
  });
});
