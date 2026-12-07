import { describe, expect, it } from "vitest";
import {
  badgeStatesForMessage,
  emailActionBadgeOrder,
  suggestedActionsForMessage
} from "./email-action-badges";

/**
 * Final suggestion mapping (verified against src/lib/types.ts):
 * - InboxMessageListItem carries `triage: EmailTriageV2` (with `queue`) plus a
 *   derived `recommendedAction: "reply" | "create_work" | "review" | "none"`.
 * - RoutedEmailMessage (default `/api/email/messages` branch) carries only
 *   `triage`; `recommendedAction` is not present, so suggestions must be
 *   derivable from `triage.queue` alone.
 * - Server derivation (email-service.ts deriveInboxRecommendedAction):
 *   queue "needs_reply" -> recommendedAction "reply";
 *   queue "to_do"       -> recommendedAction "create_work".
 *
 * Mapping implemented here:
 * - queue "needs_reply"            -> reply suggested
 * - queue "to_do"                  -> reply + work + contacts suggested
 * - recommendedAction "reply"      -> reply suggested
 * - recommendedAction "create_work"-> work + contacts suggested
 */
describe("suggestedActionsForMessage", () => {
  it("suggests reply for needs_reply and to_do triage queues", () => {
    expect([...suggestedActionsForMessage({ queue: "needs_reply" })]).toEqual(["reply"]);
    expect([...suggestedActionsForMessage({ queue: "to_do" })]).toEqual(["work", "contacts", "reply"]);
  });

  it("suggests work and contacts for a create_work recommended action", () => {
    expect([...suggestedActionsForMessage({ recommendedAction: "create_work" })]).toEqual(["work", "contacts"]);
  });

  it("suggests reply for a reply recommended action", () => {
    expect([...suggestedActionsForMessage({ recommendedAction: "reply" })]).toEqual(["reply"]);
  });

  it("suggests nothing for review/none recommended actions or other queues", () => {
    expect(suggestedActionsForMessage({ recommendedAction: "review" }).size).toBe(0);
    expect(suggestedActionsForMessage({ recommendedAction: "none" }).size).toBe(0);
    expect(suggestedActionsForMessage({ queue: "waiting" }).size).toBe(0);
    expect(suggestedActionsForMessage({ queue: "fyi" }).size).toBe(0);
    expect(suggestedActionsForMessage({}).size).toBe(0);
  });
});

describe("badgeStatesForMessage", () => {
  it("defaults to none when there are no jobs and no suggestion", () => {
    expect(badgeStatesForMessage({ queue: "fyi" }, [])).toEqual({
      reply: "none",
      contacts: "none",
      work: "none",
      calendar: "none",
      research: "none"
    });
  });

  it("marks suggested actions pink when no job exists", () => {
    const states = badgeStatesForMessage({ queue: "needs_reply" }, []);
    expect(states.reply).toBe("suggested");
    expect(states.contacts).toBe("none");
  });

  it("precedence: active > done > suggested > none", () => {
    const states = badgeStatesForMessage({ queue: "to_do" }, [
      { actionType: "reply", status: "running" },
      { actionType: "work", status: "succeeded" }
    ]);
    expect(states.reply).toBe("active");
    expect(states.work).toBe("done");
    expect(states.contacts).toBe("suggested");
    expect(states.calendar).toBe("none");
    expect(states.research).toBe("none");
  });

  it("treats queued and running jobs as active", () => {
    expect(badgeStatesForMessage({}, [{ actionType: "research", status: "queued" }]).research).toBe("active");
    expect(badgeStatesForMessage({}, [{ actionType: "research", status: "running" }]).research).toBe("active");
  });

  it("falls back to suggested/none for failed and cancelled jobs", () => {
    const failed = badgeStatesForMessage({ queue: "needs_reply" }, [{ actionType: "reply", status: "failed" }]);
    expect(failed.reply).toBe("suggested");
    const cancelled = badgeStatesForMessage({}, [{ actionType: "calendar", status: "cancelled" }]);
    expect(cancelled.calendar).toBe("none");
  });

  it("uses the first job entry per action (latest job is listed first)", () => {
    const states = badgeStatesForMessage({}, [
      { actionType: "reply", status: "succeeded" },
      { actionType: "reply", status: "failed" }
    ]);
    expect(states.reply).toBe("done");
  });

  it("covers every action in the badge order", () => {
    const states = badgeStatesForMessage({}, []);
    expect(Object.keys(states).sort()).toEqual([...emailActionBadgeOrder].sort());
  });
});
