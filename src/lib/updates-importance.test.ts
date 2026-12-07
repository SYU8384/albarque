import { expect, it } from "vitest";
import { curateUpdateImportance, routineUpdateNotice, type UpdateImportance } from "./updates-importance";
const quote = "Your research contract deadline moved to November 12.";
const finding = (importance: Partial<UpdateImportance> = {}) => ({ decision: "surface", reason: "changed", summary: quote,
  significance: "The revised deadline affects your active contract.", urgent: true,
  importance: { category: "project" as const, consequence: "The contract now needs your decision.", evidence: quote, ...importance } });
const keys = { situationKey: "owned-thread", changeKey: (text: string) => text };
const now = new Date("2026-11-09T00:00:00Z");
it("requires a consequence and exact cited evidence without trusting model keys or urgency", () => {
  expect(curateUpdateImportance(finding({ situationKey: "invented", changeKey: "invented" }), [quote], keys, now)).toMatchObject({ decision: "surface", urgent: false, importance: { situationKey: keys.situationKey, changeKey: quote } });
  expect(curateUpdateImportance(finding({ evidence: "Uncited invented project deadline" }), [quote], keys, now).decision).toBe("skip");
  expect(curateUpdateImportance(finding({ consequence: "" }), [quote], keys, now).decision).toBe("skip");
  expect(curateUpdateImportance({ ...finding(), importance: undefined }, [quote], keys, now).decision).toBe("skip");
});
it("accepts evidence the model reformatted without changing its words, but not different words", () => {
  const source = "Your research contract deadline moved to November 12.";
  const reformatted = ["“Your research contract deadline moved to November 12”", "- your RESEARCH contract   deadline moved to **November 12**."];
  for (const evidence of reformatted) {
    expect(curateUpdateImportance(finding({ evidence }), [source], keys, now).decision).toBe("surface");
  }
  expect(curateUpdateImportance(finding({ evidence: "Your research contract deadline moved to November 20." }), [source], keys, now).decision).toBe("skip");
  // Too little text survives the loose comparison to count as a quote.
  expect(curateUpdateImportance(finding({ evidence: "!!! ??? Nov 1" }), [source + " Nov 1"], keys, now).decision).toBe("skip");
});
it.each([
 "Stripe says an account was created and asks you to verify your email.",
 "Ko-fi sent an email activation code.",
 "Google says Albarque was granted access. If this wasn't you, check your account.",
 "Your parcel is expected tomorrow, with delivery planned for the front door.",
 "メールアドレスを確認してください。認証コードは123456です。",
 "账户已创建，请验证邮箱。",
])("keeps routine notices in Inbox: %s", text => {
  expect(routineUpdateNotice(text)).toBe(true);
  expect(curateUpdateImportance({ ...finding({ evidence: text }), summary: text }, [text], keys, now).decision).toBe("skip");
});
it.each(["Your payment failed.", "Your flight was cancelled.", "Your delivery is delayed; choose a new date.", "Unauthorized access was detected on your account."])("retains consequential exceptions: %s", text => {
  expect(routineUpdateNotice(text)).toBe(false);
  expect(curateUpdateImportance({ ...finding({ evidence: text }), summary: text }, [text], keys, now).decision).toBe("surface");
});
it("interrupts only for evidenced imminent deadlines or serious security risks", () => {
  const deadline = "You must sign by 2026-11-09 18:00 UTC.";
  expect(curateUpdateImportance(finding({ evidence: deadline, actionBy: "2026-11-09T18:00:00Z", urgencyEvidence: deadline }), [deadline], keys, now).urgent).toBe(true);
  expect(curateUpdateImportance(finding({ actionBy: "2026-11-09T18:00:00Z", urgencyEvidence: "Invented deadline by 18:00" }), [quote], keys, now).urgent).toBe(false);
  expect(curateUpdateImportance(finding({ evidence: deadline, actionBy: "2026-11-08T18:00:00Z", urgencyEvidence: deadline }), [deadline], keys, now).urgent).toBe(false);
  const incident = "Unauthorized access was detected on your account.";
  expect(curateUpdateImportance(finding({ category: "security", evidence: incident }), [incident], keys, now).urgent).toBe(true);
  const conditional = "If this wasn't you, your account may be compromised.";
  expect(curateUpdateImportance(finding({ category: "security", evidence: conditional }), [conditional], keys, now).urgent).toBe(false);
});
it("cannot disguise a routine account confirmation with a consequential-sounding summary", () => {
  const text = "Your account was created. Please verify your email.";
  expect(curateUpdateImportance({ ...finding({ evidence: text }), summary: "An important security change affects your plans." }, [text], keys, now).decision).toBe("skip");
});
it("retains skips and resolutions", () => {
  expect(curateUpdateImportance({ decision: "resolved", reason: "completed" }, [], keys)).toEqual({ decision: "resolved", reason: "completed" });
});

it("retains a later evidenced deadline for one future urgency recheck without interrupting now", () => {
 const evidence="The revised contract must be signed by 2026-11-12 18:00 UTC.";
 const result=curateUpdateImportance(finding({evidence,actionBy:"2026-11-12T18:00:00Z",urgencyEvidence:evidence}),[evidence],keys,now);
 expect(result.urgent).toBe(false);
 expect(result.importance?.actionBy).toBe("2026-11-12T18:00:00.000Z");
});

it("surfaces a personally directed substantive request with cited evidence", () => {
  const request = "Could you please look over the short version of a questionnaire and share your view as an urban planner?";
  expect(curateUpdateImportance(finding({ category: "personal_request", evidence: request, consequence: "A colleague seeks your research expertise." }), [request], keys, now).decision).toBe("surface");
});

it("requires the personal request to be supported by the cited evidence", () => {
  const request = "Could you review my questionnaire?";
  expect(curateUpdateImportance(finding({ category: "personal_request", evidence: request, consequence: "A colleague requests feedback." }), ["Unrelated message text"], keys, now).decision).toBe("skip");
});
