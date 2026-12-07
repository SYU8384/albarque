import type { SuggestionAssessment } from "./work-suggestion-policy";
export function personalAssessment(patch: Partial<SuggestionAssessment> = {}): SuggestionAssessment {
  return { version: 1, ownership: "user", basis: "direct_request", emailType: "personal_correspondence", relevance: "The sender asks you for your project report.", ownershipEvidence: [{messageId:"m",quote:"Alex, please send your report."}], relevanceEvidence: [{messageId:"m",quote:"Alex, please send your report."}], confidence:0.9, action:"Send the project report", destination:"for_you", resolved:false, ...patch };
}
