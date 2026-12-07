import { expect, it } from "vitest";
import { managerRuntimeFailure, managerFailureDiagnostic } from "./manager-runtime-failure";
it("gives administrators actionable billing guidance without exposing diagnostics", () => {
 const result=managerRuntimeFailure({reply:"",error:"LLM_BLOCKED: insufficient_balance private provider body",citations:[],proposedMutations:[]},true);
 expect(result.code).toBe("insufficient_balance");expect(result.error).toContain("Settings > AI providers");expect(result.error).not.toContain("private provider body");
});
it("does not encourage automatic retry after uncertain tool execution",()=>{
 expect(managerRuntimeFailure({reply:"",error:"LLM_UNCERTAIN: unreachable",citations:[],proposedMutations:[]},false).retryable).toBe(false);
});
it("distinguishes context and capacity failures without exposing raw details", () => {
 expect(managerFailureDiagnostic("MEMORY_RETRIEVAL_UNAVAILABLE")).toBe("context_unavailable");
 expect(managerFailureDiagnostic("LLM_BLOCKED: capacity_wait")).toBe("capacity_wait");
 expect(managerFailureDiagnostic("upstream private-secret")).toBe("runtime_unavailable");
 const failure=managerRuntimeFailure({reply:"",error:"MEMORY_RETRIEVAL_UNAVAILABLE",citations:[],proposedMutations:[]},true);
 expect(failure.error).toContain("conversation context");expect(failure.code).toBe("context_unavailable");
});