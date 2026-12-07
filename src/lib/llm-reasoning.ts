import type {LlmWorkflow} from "./llm-admin";
/** Bounded workflow policy; task text cannot raise the reasoning budget. */
export function workflowReasoning(workflow:LlmWorkflow):"low"|"medium"|"high" {
 switch(workflow){
 case "chat": case "email_research": case "manage_memory": case "propose_folder_tree": case "revise_folder_tree": case "generate_agent_skill": case "product_feedback_analysis": return "high";
 case "triage_email_event": case "process_email_event": case "generate_indexes": case "propose_email_label": case "evaluate_email_policies": case "evaluate_email_label_intent": return "low";
 default:return "medium";
 }
}
