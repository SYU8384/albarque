import type { ModelJsonSchema } from "./direct-provider";

/** Strict JSON schema for non-evidence `triage_email_event` responses. */
export function emailTriageJsonSchema(): ModelJsonSchema {
  return {
    name: "email_triage_response",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["reply", "citations", "proposedMutations", "emailTriage"],
      properties: {
        reply: { type: "string" },
        citations: { type: "array", items: { type: "string" } },
        proposedMutations: { type: "array", items: { type: "string" } },
        emailTriage: {
          type: "object",
          additionalProperties: false,
          required: [
            "relevance",
            "action",
            "queue",
            "priority",
            "disposition",
            "confidence",
            "reason",
            "summary",
            "suggestedAction",
            "evidence",
            "topicSlugs",
            "customLabelSlugs",
            "flags",
            "dueAt",
            "workInvitation",
            "conversation",
          ],
          properties: {
            relevance: {
              type: "string",
              enum: ["actionable_work", "useful_work_context", "generic_bulk", "unrelated", "abusive"],
            },
            action: {
              type: "string",
              enum: ["reply", "do", "decide", "wait", "none"],
            },
            queue: {
              type: "string",
              enum: ["needs_reply", "to_do", "review", "waiting", "fyi"],
            },
            priority: {
              type: "string",
              enum: ["high", "medium", "low"],
            },
            disposition: {
              type: "string",
              enum: ["inbox", "archived", "spam", "system_hidden"],
            },
            confidence: { type: ["number", "null"] },
            reason: { type: "string" },
            summary: { type: "string" },
            suggestedAction: { type: "string" },
            evidence: { type: "array", items: { type: "string" } },
            topicSlugs: { type: "array", items: { type: "string" } },
            customLabelSlugs: { type: "array", items: { type: "string" } },
            flags: { type: "array", items: { type: "string" } },
            dueAt: { type: ["string", "null"] },
            workInvitation: {
              anyOf: [
                { type: "null" },
                {
                  type: "object",
                  additionalProperties: false,
                  required: ["contextIndex", "contextQuote", "date", "quote"],
                  properties: {
                    contextIndex: { type: "integer" },
                    contextQuote: { type: "string" },
                    date: { type: "string" },
                    quote: { type: "string" },
                  },
                },
              ],
            },
            conversation: {
              anyOf: [
                { type: "null" },
                {
                  type: "object",
                  additionalProperties: false,
                  required: ["nextActor", "confidence", "reason", "evidence", "nextCheckAt"],
                  properties: {
                    nextActor: {
                      type: "string",
                      enum: ["user", "other", "resolved", "uncertain"],
                    },
                    confidence: { type: "number" },
                    reason: { type: "string" },
                    evidence: { type: "array", items: { type: "string" } },
                    nextCheckAt: { type: ["string", "null"] },
                  },
                },
              ],
            },
          },
        },
      },
    },
  };
}
