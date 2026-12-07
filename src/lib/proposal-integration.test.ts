import { describe, expect, it } from "vitest";
import {
  buildProposalConversationSummaries,
  canonicalProposalIdentity,
  integrateProposalCandidates,
  mergeUnlockedProposalFields,
  proposalEvidenceConflicts,
  type ProposalCandidate,
} from "./proposal-integration";

describe("proposalEvidenceConflicts", () => {
  const extraction = (overrides: Record<string, unknown>) => ({
    label: "Yifan Xu",
    organization: "Okayama University",
    reason: "Co-PI on an ongoing research project.",
    relationshipSummary: "Email correspondence is conducted in Japanese with Yifan Xu in CC.",
    evidence: ["Yifan Xu (Okayama University, co-PI)"],
    ...overrides,
  });

  it("ignores re-extractions that differ only in prose or evidence wording", () => {
    expect(proposalEvidenceConflicts([
      { field: "contact", value: extraction({}) },
      { field: "contact", value: extraction({ reason: "Co-PI on the RA collaboration.", relationshipSummary: "and Yifan Xu (Okayama University, co-PI)", evidence: ["other quote"] }) },
    ])).toEqual([]);
  });

  it("reports a disagreeing fact once, by field name, with plain values", () => {
    expect(proposalEvidenceConflicts([
      { field: "contact", value: extraction({}) },
      { field: "contact", value: extraction({ organization: "Hollin University" }) },
      { field: "contact", value: extraction({ organization: " okayama  university " }) },
    ])).toEqual([{ field: "organization", values: ["Okayama University", "Hollin University"] }]);
  });

  it("ignores titles and compares scalar fact fields", () => {
    expect(proposalEvidenceConflicts([
      { field: "title", value: "Create relationship: A" },
      { field: "title", value: "Create relationship: B" },
      { field: "calendarItem.startsAt", value: "2026-12-01T10:00:00+09:00" },
      { field: "calendarItem.startsAt", value: "2026-12-02T10:00:00+09:00" },
    ])).toEqual([{ field: "startsAt", values: ["2026-12-01T10:00:00+09:00", "2026-12-02T10:00:00+09:00"] }]);
  });
});

function projectCandidate(
  overrides: Partial<ProposalCandidate> = {},
): ProposalCandidate {
  return {
    candidateId: "candidate-project",
    kind: "project",
    operation: "create",
    fields: {
      title: "Notewell",
      summary: "Research and engineering workspace.",
    },
    aliases: ["Notewell"],
    source: {
      id: "message-github",
      type: "email",
      conversationKey: "github-thread",
      sender: "notifications@github.com",
      subject: "Notewell CI failed",
      receivedAt: "2026-08-08T10:00:00.000Z",
    },
    fieldEvidence: [
      { field: "title", sourceId: "message-github", excerpt: "example-org/notewell" },
    ],
    ...overrides,
  };
}

describe("intent-centered proposal integration", () => {
  it("integrates exact normalized Project aliases across GitHub, Vercel, and Railway evidence", () => {
    const candidates = [
      projectCandidate(),
      projectCandidate({
        candidateId: "candidate-vercel",
        aliases: ["notewell"],
        source: {
          id: "message-vercel",
          type: "email",
          conversationKey: "vercel-thread",
          sender: "notifications@vercel.com",
          subject: "Notewell deployment failed",
          receivedAt: "2026-08-09T10:00:00.000Z",
        },
        fieldEvidence: [
          { field: "summary", sourceId: "message-vercel", excerpt: "Production deployment" },
        ],
      }),
      projectCandidate({
        candidateId: "candidate-railway",
        aliases: ["NOTEWELL"],
        source: {
          id: "message-railway",
          type: "email",
          conversationKey: "railway-thread",
          sender: "hello@notify.railway.app",
          subject: "Notewell build failed",
          receivedAt: "2026-08-10T10:00:00.000Z",
        },
      }),
    ];

    const result = integrateProposalCandidates(candidates);

    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0]).toMatchObject({
      kind: "project",
      topicKey: "alias:notewell",
      sourceCount: 3,
    });
    expect(result.proposals[0].sources.map((source) => source.id)).toEqual([
      "message-github",
      "message-vercel",
      "message-railway",
    ]);
    expect(result.proposals[0].fieldEvidence).toHaveLength(3);
  });

  it("keeps distinct Tasks under one Project separate while integrating the same parent and action", () => {
    const base = projectCandidate({
      candidateId: "task-a",
      kind: "task",
      parentIdentity: "project:alias:notewell",
      actionIdentity: "fix production deployment",
      fields: { title: "Fix production deployment" },
      aliases: [],
    });
    const result = integrateProposalCandidates([
      base,
      { ...base, candidateId: "task-a-2", source: { ...base.source, id: "task-source-2" } },
      {
        ...base,
        candidateId: "task-b",
        actionIdentity: "investigate ci failure",
        fields: { title: "Investigate CI failure" },
        source: { ...base.source, id: "task-source-3" },
      },
    ]);

    expect(result.proposals).toHaveLength(2);
    expect(result.proposals.map((proposal) => proposal.sourceCount).sort()).toEqual([1, 2]);
  });

  it("does not auto-merge semantic title similarity and emits a Possible duplicate", () => {
    const result = integrateProposalCandidates([
      projectCandidate({ aliases: [], fields: { title: "Notewell" } }),
      projectCandidate({
        candidateId: "candidate-related",
        aliases: [],
        fields: { title: "Notewell development" },
        source: { ...projectCandidate().source, id: "message-related" },
      }),
    ]);

    expect(result.proposals).toHaveLength(2);
    expect(result.matchCandidates).toEqual([
      expect.objectContaining({ status: "possible", reason: "similar_title" }),
    ]);
  });

  it("preserves user-edited fields while new evidence synthesizes unlocked fields", () => {
    expect(
      mergeUnlockedProposalFields(
        { title: "My Notewell project", summary: "Old summary" },
        { title: "Notewell", summary: "New evidence summary", outcome: "Ship reliably" },
        ["title"],
      ),
    ).toEqual({
      fields: {
        title: "My Notewell project",
        summary: "New evidence summary",
        outcome: "Ship reliably",
      },
      conflicts: [
        expect.objectContaining({ field: "title", existingValue: "My Notewell project" }),
      ],
    });
  });

  it("projects one Email conversation card onto shared canonical proposals and filters by sender", () => {
    const integrated = integrateProposalCandidates([
      projectCandidate(),
      projectCandidate({
        candidateId: "candidate-task",
        kind: "task",
        aliases: [],
        parentIdentity: "project:alias:notewell",
        actionIdentity: "fix deployment",
        fields: { title: "Fix deployment" },
      }),
      projectCandidate({
        candidateId: "candidate-vercel",
        aliases: ["notewell"],
        source: {
          id: "message-vercel",
          type: "email",
          conversationKey: "vercel-thread",
          sender: "notifications@vercel.com",
          subject: "Notewell deployment failed",
          receivedAt: "2026-08-09T10:00:00.000Z",
        },
      }),
    ]);

    const conversations = buildProposalConversationSummaries(
      integrated.proposals,
      "notifications@github.com",
    );

    expect(conversations).toHaveLength(1);
    expect(conversations[0]).toMatchObject({
      conversationKey: "github-thread",
      sender: "notifications@github.com",
      messageCount: 1,
      proposalCount: 2,
    });
  });
});

describe("canonicalProposalIdentity", () => {
  it("prefers existing object IDs, then verified external IDs, then exact aliases", () => {
    expect(canonicalProposalIdentity(projectCandidate({ existingObjectId: "project-1" }))).toBe(
      "object:project-1",
    );
    expect(
      canonicalProposalIdentity(
        projectCandidate({ existingObjectId: undefined, verifiedExternalId: "github:example-org/notewell" }),
      ),
    ).toBe("external:github:example-org/notewell");
    expect(canonicalProposalIdentity(projectCandidate())).toBe("alias:notewell");
  });
});
