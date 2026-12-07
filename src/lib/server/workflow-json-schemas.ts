import type { ModelJsonSchema } from "./direct-provider";

const nullableString = { type: ["string", "null"] } as const;
const nullableNumber = { type: ["number", "null"] } as const;
const nullableBoolean = { type: ["boolean", "null"] } as const;

function strictObject(
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) {
  return {
    type: "object",
    additionalProperties: false,
    required,
    properties,
  };
}

function nullable(schema: Record<string, unknown>) {
  return { anyOf: [{ type: "null" }, schema] };
}

/** Strict JSON schema for `calendarUpdateWording`. */
export function calendarUpdateWordingJsonSchema(): ModelJsonSchema {
  return {
    name: "calendar_update_wording",
    schema: strictObject({
      decision: { type: "string", enum: ["surface"] },
      summary: { type: "string" },
      significance: { type: "string" },
      nextStep: { type: "string" },
    }),
  };
}

/** Strict JSON schema for non-sent-review `proactivePrompt` assessments. */
export function proactiveUpdatesAssessmentJsonSchema(): ModelJsonSchema {
  const quoteRef = strictObject({
    messageId: { type: "string" },
    quoteId: nullableString,
    quote: nullableString,
  });

  return {
    name: "proactive_updates_assessment",
    schema: strictObject({
      decision: { type: "string", enum: ["skip", "surface"] },
      reason: { type: "string" },
      confidence: nullableNumber,
      personallyDirected: nullableBoolean,
      resolved: nullableBoolean,
      kind: { anyOf: [{ type: "null" }, { type: "string", enum: ["attention", "development", "opportunity"] }] },
      replyAppropriate: nullableBoolean,
      topic: { anyOf: [{ type: "null" }, { type: "string", enum: ["security"] }] },
      serviceNotice: nullableBoolean,
      summary: nullableString,
      significance: nullableString,
      nextStep: nullableString,
      nextStepKind: { anyOf: [{ type: "null" }, { type: "string", enum: ["other"] }] },
      developmentKey: nullableString,
      importance: nullable(
        strictObject({
          category: {
            type: "string",
            enum: ["deadline", "money", "security", "project", "commitment", "personal_request"],
          },
          consequence: { type: "string" },
          evidence: { type: "string" },
          actionBy: nullableString,
          urgencyEvidence: nullableString,
        }),
      ),
      followUp: nullable(
        strictObject({
          reason: { type: "string", enum: ["request", "delivery_failure", "material_error", "deadline"] },
          quote: { type: "string" },
          actionBy: nullableString,
        }),
      ),
      evidence: nullable({ type: "array", items: quoteRef }),
      relevanceEvidence: nullable({
        type: "array",
        items: strictObject({
          contextId: { type: "string" },
          quote: { type: "string" },
        }),
      }),
      confirmedFacts: nullable({
        type: "array",
        items: strictObject({
          text: { type: "string" },
          evidence: { type: "array", items: quoteRef },
        }),
      }),
      unresolvedFacts: nullable({ type: "array", items: { type: "string" } }),
      sourceReferences: nullable({
        type: "array",
        items: strictObject({
          messageId: { type: "string" },
          label: { type: "string" },
        }),
      }),
      deadlineAt: nullableString,
      deadlineQuote: nullableString,
      eventAt: nullableString,
      eventQuote: nullableString,
    }),
  };
}

/** Strict JSON schema for `propose_workspace_updates_from_email` responses. */
export function emailWorkspaceProposalJsonSchema(): ModelJsonSchema {
  const evidenceItem = strictObject({
    messageId: { type: "string" },
    quote: { type: "string" },
  });

  const suggestionAssessment = strictObject({
    ownership: { type: "string", enum: ["user", "someone_else", "none", "uncertain"] },
    basis: {
      type: "string",
      enum: ["direct_request", "user_commitment", "account_obligation", "optional_opportunity", "notice"],
    },
    emailType: {
      type: "string",
      enum: ["personal_correspondence", "invitation", "service_notice", "development_notification", "newsletter", "promotion", "other"],
    },
    destination: { type: "string", enum: ["for_you", "consider", "none"] },
    relevance: { type: "string" },
    action: { type: "string" },
    confidence: { type: "number" },
    resolved: { type: "boolean" },
    ownershipEvidence: { type: "array", items: evidenceItem },
    relevanceEvidence: { type: "array", items: evidenceItem },
    deadlineEvidence: nullable({ type: "array", items: evidenceItem }),
    missingInformation: nullable({ type: "array", items: { type: "string" } }),
    helpKind: { anyOf: [{ type: "null" }, { type: "string", enum: ["decide", "reply", "prepare", "follow_up"] }] },
    explanation: nullableString,
    title: nullableString,
    deadlineDate: nullableString,
    deadlineAt: nullableString,
    deadlineLabel: nullableString,
  });

  return {
    name: "email_workspace_proposal",
    schema: strictObject({
      reply: { type: "string" },
      citations: { type: "array", items: { type: "string" } },
      proposedMutations: { type: "array", items: { type: "string" } },
      emailWorkspaceProposal: strictObject({
        packetTitle: { type: "string" },
        replySuggested: nullableBoolean,
        summary: { type: "string" },
        reason: { type: "string" },
        confidence: nullableNumber,
        existingMatches: {
          type: "array",
          items: strictObject({
            objectType: {
              type: "string",
              enum: ["relationship", "opportunity", "project", "task", "calendar_item", "note"],
            },
            objectId: { type: "string" },
            matchReason: { type: "string" },
          }),
        },
        proposals: {
          type: "array",
          items: strictObject({
            id: nullableString,
            existingObjectId: nullableString,
            kind: {
              type: "string",
              enum: ["relationship", "opportunity", "task", "calendar_item", "project", "affiliation", "note", "none"],
            },
            title: nullableString,
            summary: nullableString,
            reason: { type: "string" },
            evidence: { type: "array", items: { type: "string" } },
            confidence: nullableNumber,
            dedupeKey: nullableString,
            dependsOnProposalIds: { type: "array", items: { type: "string" } },
            projectProposalId: nullableString,
            selected: nullableBoolean,
            suggestionAssessment: nullable(suggestionAssessment),
            relationship: nullable(
              strictObject({
                label: nullableString,
                kind: nullableString,
                email: nullableString,
                primaryEmailNormalized: nullableString,
                entityType: { anyOf: [{ type: "null" }, { type: "string", enum: ["person", "organization"] }] },
                organization: nullableString,
                organizationParentName: nullableString,
                organizationRole: nullableString,
                relationshipToUser: nullableString,
                phone: nullableString,
                location: nullableString,
                status: nullableString,
                notes: nullableString,
                importance: nullableString,
                relationshipSummary: nullableString,
                lastInteractionAt: nullableString,
                nextFollowUpAt: nullableString,
                identities: nullable({
                  type: "array",
                  items: strictObject({
                    kind: { type: "string" },
                    value: { type: "string" },
                    label: nullableString,
                  }),
                }),
              }),
            ),
            opportunity: nullable(
              strictObject({
                title: nullableString,
                kind: nullableString,
                contactId: nullableString,
                status: nullableString,
                stage: nullableString,
                valueLabel: nullableString,
                valueAmount: nullableNumber,
                valueCurrency: nullableString,
                deadlineAt: nullableString,
                nextAction: nullableString,
                nextActionDueAt: nullableString,
                decisionAt: nullableString,
                riskSummary: nullableString,
                notes: nullableString,
              }),
            ),
            task: nullable(
              strictObject({
                title: nullableString,
                status: nullableString,
                priority: nullableString,
                projectId: nullableString,
                opportunityId: nullableString,
                contactId: nullableString,
                dueAt: nullableString,
                deadlineAt: nullableString,
                deadlineDate: nullableString,
                scheduledStartAt: nullableString,
                scheduledEndAt: nullableString,
                categoryKey: nullableString,
                blockedReason: nullableString,
              }),
            ),
            calendarItem: nullable(
              strictObject({
                title: nullableString,
                kind: nullableString,
                startsAt: nullableString,
                endsAt: nullableString,
                endsAtQuote: nullableString,
                allDay: nullableBoolean,
                location: nullableString,
                notes: nullableString,
                colorId: nullableString,
                reminderMinutes: nullableNumber,
              }),
            ),
            project: nullable(
              strictObject({
                title: nullableString,
                kind: nullableString,
                status: nullableString,
                goalIds: nullable({ type: "array", items: { type: "string" } }),
                summary: nullableString,
                outcome: nullableString,
                startsAt: nullableString,
                targetAt: nullableString,
                progressPercent: nullableNumber,
                riskSummary: nullableString,
                blockerSummary: nullableString,
                opportunityId: nullableString,
                nextActionTaskId: nullableString,
              }),
            ),
            affiliation: nullable(
              strictObject({
                personId: nullableString,
                organizationId: nullableString,
                title: nullableString,
                department: nullableString,
                startsAt: nullableString,
                endsAt: nullableString,
                status: nullableString,
                isPrimary: nullableBoolean,
              }),
            ),
            note: nullable(
              strictObject({
                noteId: nullableString,
                title: nullableString,
                folderPath: nullableString,
                noteType: nullableString,
                bodyMd: nullableString,
              }),
            ),
          }),
        },
      }),
    }),
  };
}
