import { describe, expect, it } from "vitest";
import { isValidAgentWorkflowOutput, parseAgentResponse } from "./agent-policy";

describe("workflow health output validation", () => {
  it("rejects HTTP-success prose and the wrong structured result", () => {
    expect(isValidAgentWorkflowOutput("chat", "provider unavailable")).toBe(false);
    expect(isValidAgentWorkflowOutput("draft_outreach_email", JSON.stringify({reply:"done",proposedMutations:[]}))).toBe(false);
    expect(isValidAgentWorkflowOutput("draft_outreach_email", JSON.stringify({outreachDraft:{subject:"",body:""}}))).toBe(false);
  });
  it("accepts validated results and legitimate negative decisions", () => {
    expect(isValidAgentWorkflowOutput("draft_outreach_email", JSON.stringify({outreachDraft:{subject:"Hello",body:"An evidenced introduction"}}))).toBe(true);
    expect(isValidAgentWorkflowOutput("evaluate_email_label_intent", JSON.stringify({emailLabelIntentMatch:{matched:false,reason:"Not related"}}))).toBe(true);
    expect(isValidAgentWorkflowOutput("evaluate_email_policies", JSON.stringify({bundledMailPolicyResult:{decisions:[]}}))).toBe(true);
  });
  it("does not require a proposed action for chat or treat setup errors as healthy", () => {
    expect(isValidAgentWorkflowOutput("chat", JSON.stringify({reply:"No action needed",proposedMutations:[]}))).toBe(true);
    expect(isValidAgentWorkflowOutput("chat", JSON.stringify({reply:"Unavailable",proposedMutations:[],error:"runtime unavailable"}))).toBe(false);
  });
});
it("retains sent-email learning and permits an empty learning result", () => {
  const content = JSON.stringify({reply:"",proposedMutations:[],sentEmailLearning:{writingProfile:{language:"ja",guidance:"Use concise paragraphs"},activities:[]}});
  expect(isValidAgentWorkflowOutput("learn_from_sent_email",content)).toBe(true);
  expect(parseAgentResponse(content).sentEmailLearning).toEqual({writingProfile:{language:"ja",guidance:"Use concise paragraphs"},activities:[]});
});
it("normalizes one exact reconciliation envelope without accepting compound mutations", () => {
  const plan = { kind: "update", suggestionIds: ["pending"], targetIds: ["saved"], title: "Context", bodyMd: "Complete updated context.", reason: "Compatible addition." };
  const content = JSON.stringify({ reply: "", citations: [], proposedMutations: [{ memoryReconciliation: plan }] });
  expect(parseAgentResponse(content).memoryReconciliation).toEqual(plan);
  expect(parseAgentResponse(content).proposedMutations).toEqual([]);
  expect(parseAgentResponse(JSON.stringify({ reply: "", proposedMutations: [{ memoryReconciliation: plan, action: "delete_note" }] })).memoryReconciliation).toBeUndefined();
  expect(parseAgentResponse(JSON.stringify({ reply: "", proposedMutations: [{ memoryReconciliation: plan }, { memoryReconciliation: plan }] })).memoryReconciliation).toBeUndefined();
  expect(parseAgentResponse(JSON.stringify({ reply: "", proposedMutations: [{ memoryReconciliation: plan }], memoryReconciliation: null })).memoryReconciliation).toBeNull();
});