import { expect, it } from "vitest";
import type { ChatMessage } from "./types";
import { groupUpdatesSecurity, isSecurityHighlight } from "./updates-security";
const notice = (id: string, createdAt = "2026-10-27T01:00:00Z"): ChatMessage => ({ id, role: "assistant", body: "Security update", createdAt, proactive: { eventId: id, sourceMessageId: id, sender: "Service", receivedAt: createdAt, highlight: { topic: "security", kind: "attention", summary: "Update the affected installation.", nextStep: "Check your installed version first.", significance: "A required update", replyAppropriate: false, evidence: [{ messageId: id, quote: "Required update" }] } } });
it("combines adjacent security notices without losing their source or reply identities", () => {
 const messages = [notice("cloudflare"), notice("more")];
 const groups = groupUpdatesSecurity(messages);
 expect(groups).toEqual([messages]); expect(groups[0][1]).toBe(messages[1]);
});
it("preserves unread boundaries, chat replies, ordinary updates and unknown dates", () => {
 const a=notice("a"), b=notice("b");
 expect(groupUpdatesSecurity([a,b], "b")).toEqual([[a],[b]]);
 for (const middle of [{ id: "reply", role: "user", body: "Explain this" }, { ...notice("ordinary"), proactive: undefined }, { ...notice("unknown"), createdAt: undefined }] as ChatMessage[]) expect(groupUpdatesSecurity([a,middle,b])).toHaveLength(3);
});
it("uses the viewer's calendar day and caps digest size", () => {
 const a=notice("a","2026-10-26T23:30:00Z"), b=notice("b","2026-10-27T00:30:00Z");
 expect(groupUpdatesSecurity([a,b], undefined, "UTC")).toHaveLength(2);
 expect(groupUpdatesSecurity([a,b], undefined, "Asia/Tokyo")).toHaveLength(1);
 expect(groupUpdatesSecurity(Array.from({length:7},(_,i)=>notice(String(i)))).map(g=>g.length)).toEqual([6,1]);
});
it("recognizes explicit older security notices without grouping replyable or sent-review items", () => {
 const message=notice("legacy"); delete message.proactive!.highlight!.topic;
 expect(isSecurityHighlight(message)).toBe(false);
 message.proactive!.highlight!.summary="Security notice: required tunnel update.";
 expect(isSecurityHighlight(message)).toBe(true);
 message.proactive!.highlight!.postSendReview=true; expect(isSecurityHighlight(message)).toBe(false);
 message.proactive!.highlight!.postSendReview=false; message.proactive!.highlight!.replyAppropriate=true; expect(isSecurityHighlight(message)).toBe(false);
});
