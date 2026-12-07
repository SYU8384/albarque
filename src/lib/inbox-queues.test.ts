import { expect, it } from "vitest";
import type { InboxMessageListItem } from "./types";
import { inboxProcessingStep, inboxQueueTotals } from "./inbox-queues";
const counts = { suggestions: 8, important: 3, waiting: 4, fyi: 5, done: 6, spam: 2, trash: 1 };
const unread = { suggestions: 2, important: 1, waiting: 0, fyi: 3, done: 1, spam: 0, trash: 0 };
it("distinguishes matching totals from unread badges, including filtered and union views", () => {
  expect(inboxQueueTotals(["suggestions"], counts, unread, false)).toEqual({ matching: 8, unread: 2 });
  expect(inboxQueueTotals(["suggestions"], counts, unread, true)).toEqual({ matching: 2, unread: 2 });
  expect(inboxQueueTotals(["important", "suggestions", "important"], counts, unread, false)).toEqual({ matching: 11, unread: 3 });
  expect(inboxQueueTotals(["fyi"], counts, unread, false).matching).toBe(9);
  expect(inboxQueueTotals(["fyi", "waiting"], counts, unread, false).matching).toBe(9);
  expect(inboxQueueTotals([], counts, unread, false)).toEqual({ matching: 29, unread: 7 });
  expect(inboxQueueTotals([], null, null, false)).toEqual({ matching: null, unread: null });
});
it("prioritizes actual delivery/approval state over the old triage suggestion", () => {
  const message = { workflowState: "suggestions", replyState: "none", triage: { queue: "needs_reply" } } as InboxMessageListItem;
  expect(inboxProcessingStep(message)).toBe("replyNeeded");
  expect(inboxProcessingStep({ ...message, replyState: "draft_ready" })).toBe("draftReady");
  expect(inboxProcessingStep({ ...message, replyState: "delivery_problem" })).toBe("deliveryProblem");
  expect(inboxProcessingStep({ ...message, workflowState: "done", replyState: "draft_ready" })).toBe("done");
  expect(inboxProcessingStep({ ...message, workflowState: "waiting" })).toBe("fyi");
});
