import { isValidAgentWorkflowOutput } from "./agent-policy";
import { describe, expect, it } from "vitest";
import {
  buildAgentPolicyMessages,
  buildSystemPrompt,
  fallbackBootstrapMutations,
  getPinnedContextNotes,
  mutationsFromToolCalls,
  normalizeAgentResponse,
  parseAgentResponse,
  shouldIncludeIndexContext
} from "./agent-policy";
import { initialWorkspace } from "./sample-workspace";
import type { Workspace } from "./types";

describe("agent policy", () => {
  it("retains source and repository spelling for a meaning-only category", () => {
    const originalIntent = "all github emails regarding my repo albarqiue";
    const system = buildAgentPolicyMessages({ mode: "compile_email_label_intent", userMessage: originalIntent, workspaceSnapshot: initialWorkspace })[0].content;
    expect(system).toContain("GitHub as the source");
    expect(system).toContain("Copy the repository name exactly");
    const proposal = { originalIntent, target: { kind: "category", labelId: "repo" }, groups: [{ conditions: [{ matchType: "semantic_matches", matchValue: originalIntent }] }], warnings: [], summary: originalIntent };
    const response = parseAgentResponse(JSON.stringify({ reply: "", citations: [], proposedMutations: [], emailTriageRuleProposal: proposal }));
    expect(response.emailTriageRuleProposal).toEqual(proposal);
  });

  it("preserves independent sender-domain and meaning branches for a category proposal", () => {
    const groups = [
      { conditions: [{ matchType: "sender_domain", matchValue: "waseda.jp" }] },
      { conditions: [{ matchType: "semantic_matches", matchValue: "Other mail related to Waseda University" }] }
    ];
    const proposal = { originalIntent: "Waseda", target: { kind: "category", labelId: "school" }, groups, warnings: [], summary: "Waseda mail" };
    const response = parseAgentResponse(JSON.stringify({ reply: "", citations: [], proposedMutations: [], emailTriageRuleProposal: proposal }));
    expect(response.emailTriageRuleProposal).toEqual(proposal);
  });
  it("preserves briefing topics, exact source IDs and typed user-triggered actions", () => {
    const parsed = parseAgentResponse(JSON.stringify({ reply: "Briefing", citations: [], proposedMutations: [], emailSummaryReport: { title: "Hollin", windowLabel: "Today", generatedAt: "2026-10-14T00:00:00Z", overview: "Confirm the meeting.", groups: [{ id: "needs_reply", label: "Priorities", summary: "", priority: "high", items: [], topics: [{ id: "meeting", title: "Meeting", summary: "Confirm by Tuesday.", sourceMessageIds: ["message-1", "message-2"], actions: [{ kind: "draft_reply", messageId: "message-2" }, { kind: "send_email", messageId: "message-1" }] }] }] } }));
    expect(parsed.emailSummaryReport?.groups[0].topics?.[0]).toMatchObject({ sourceMessageIds: ["message-1", "message-2"], actions: [{ kind: "draft_reply", messageId: "message-2" }] });
  });
  it("tells chat to schedule an all-day placeholder from a time the user replies with, without guessing one", () => {
    const system = buildAgentPolicyMessages({ mode: "chat", userMessage: "7pm", workspaceSnapshot: initialWorkspace })[0].content;
    expect(system).toContain("all-day placeholder");
    expect(system).toContain("update_calendar_item");
    expect(system).toContain("allDay=false");
    expect(system).toContain("Never guess a time.");
  });

  it("keeps outreach brief structuring isolated from private workspace context", () => {
    const messages = buildAgentPolicyMessages({
      mode: "structure_outreach_brief",
      userMessage: "Find Japan beauty collaborations.",
      workspaceSnapshot: { ...initialWorkspace, notes: [{ ...initialWorkspace.notes[0], bodyMd: "PRIVATE NOTE MUST NOT LEAK" }] },
      outreachBriefInput: { rawRequest: "Find Japan beauty collaborations." },
    });
    expect(messages[0].content).toContain("Do not search the web");
    expect(messages[1].content).toContain("Find Japan beauty collaborations");
    expect(messages.map((message) => message.content).join("\n")).not.toContain("PRIVATE NOTE MUST NOT LEAK");
  });

  it("normalizes outreach qualification without inventing a numerical score", () => {
    const response = normalizeAgentResponse({
      reply: "Qualified.",
      outreachCandidateQualification: {
        displayName: "Acme Beauty",
        fit: "strong",
        summary: "Sustainable skincare brand.",
        fitReason: "Topic and location match.",
        contactReadiness: "outreach_ready",
        publicBusinessEmail: "partners@acme.example",
        gaps: ["Budget unknown"],
        unknowns: ["Rate"],
        claims: [{ claimType: "business_email", value: "partners@acme.example", verificationStatus: "verified", evidenceUrls: ["https://acme.example/contact"] }],
      },
    });
    expect(response.outreachCandidateQualification?.fit).toBe("strong");
    expect(response.outreachCandidateQualification).not.toHaveProperty("score");
  });

  it("builds provider-neutral messages with manager policy and workspace context", () => {
    const messages = buildAgentPolicyMessages({
      mode: "chat",
      userMessage: "What should I do today?",
      workspaceSnapshot: initialWorkspace
    });

    expect(messages[0].role).toBe("system");
    expect(messages[0].content).toContain("Albarque");
    expect(messages[1].content).toContain("What should I do today?");
  });

  it("includes server-authoritative email triage context in normal Manager turns", () => {
    const emailTriageContext = {
      scope: "full" as const,
      workflowDestinations: [{ view: "suggestions" as const, name: "Suggestions", ruleCount: 1 }],
      categories: [],
      rules: [],
      conflicts: []
    };
    const messages = buildAgentPolicyMessages({
      mode: "chat",
      userMessage: "Help me debug my Suggestions rule.",
      workspaceSnapshot: initialWorkspace,
      emailTriageContext
    });
    const payload = JSON.parse(messages[1].content);

    expect(payload.emailTriageContext).toEqual(emailTriageContext);
    expect(messages[0].content).toContain("server-authoritative operational context");
    expect(messages[0].content).toContain("Do not copy category definitions");
  });

  it("uses selected Simplified Chinese for new conversation text", () => {
    const messages = buildAgentPolicyMessages({
      mode: "chat",
      userMessage: "我今天要做什么？",
      workspaceSnapshot: initialWorkspace,
      locale: "zh-CN"
    });
    expect(messages[0].content).toContain("in Simplified Chinese, the selected Albarque language");
    expect(messages[0].content).toContain("does not change this default");
  });

  it("uses selected English even with foreign-language input", () => {
    const messages = buildAgentPolicyMessages({
      mode: "chat",
      userMessage: "What should I do today?",
      workspaceSnapshot: initialWorkspace,
      locale: "en"
    });
    expect(messages[0].content).toContain("in English, the selected Albarque language");
  });

  it("uses the authenticated account display name only as a form of address", () => {
    const messages = buildAgentPolicyMessages({
      mode: "chat",
      userMessage: "What should I do today?",
      userDisplayName: "Wen",
      workspaceSnapshot: initialWorkspace
    });

    expect(messages[0].content).toContain('preferred name is "Wen"');
    expect(messages[0].content).toContain("do not treat it as their creator/business profile");
  });

  it("uses work-oriented email triage relevance in the system prompt", () => {
    const prompt = buildSystemPrompt(initialWorkspace);

    expect(prompt).toContain("actionable_work");
    expect(prompt).toContain("useful_work_context");
    expect(prompt).toContain("Use queue needs_reply or to_do only for personal/work mail where the user likely has to act.");
    expect(prompt).toContain("Use queue review for Important/headsup mail worth noticing but not clearly actionable");
    expect(prompt).toContain("GitHub/Vercel/Railway failures");
    expect(prompt).not.toContain("Use actionable_business");
  });

  it("loads canonical files into the system prompt and keeps index out of normal chat context", () => {
    const coreNotes = [
      {
        id: "note-identity",
        title: "IDENTITY.md",
        noteType: "identity" as const,
        folderPath: "OpenClaw",
        bodyMd: "# IDENTITY.md\nAgent identity",
        frontmatter: {},
        trustState: "approved" as const,
        tags: [],
        sourceRefs: [],
        updatedAt: "2026-05-24T00:00:00.000Z"
      },
      {
        id: "note-soul",
        title: "SOUL.md",
        noteType: "soul" as const,
        folderPath: "OpenClaw",
        bodyMd: "# SOUL.md\nApproval-first.",
        frontmatter: {},
        trustState: "approved" as const,
        tags: [],
        sourceRefs: [],
        updatedAt: "2026-05-24T00:00:00.000Z"
      },
      {
        id: "note-user",
        title: "USER.md",
        noteType: "user" as const,
        folderPath: "OpenClaw",
        bodyMd: "# USER.md\nCreator profile",
        frontmatter: {},
        trustState: "approved" as const,
        tags: [],
        sourceRefs: [],
        updatedAt: "2026-05-24T00:00:00.000Z"
      },
      {
        id: "note-index",
        title: "INDEX.md",
        noteType: "index" as const,
        folderPath: "OpenClaw",
        bodyMd: "# INDEX.md\nFolder index",
        frontmatter: {},
        trustState: "approved" as const,
        tags: [],
        sourceRefs: [],
        updatedAt: "2026-05-24T00:00:00.000Z"
      },
      {
        id: "note-agents",
        title: "AGENTS.md",
        noteType: "skill" as const,
        folderPath: "OpenClaw",
        bodyMd: "# AGENTS.md\nCall me Mina.",
        frontmatter: {},
        trustState: "approved" as const,
        tags: [],
        sourceRefs: [],
        updatedAt: "2026-05-24T00:00:00.000Z"
      }
    ];
    const fillerNotes = Array.from({ length: 15 }, (_, index) => ({
      id: `filler-${index}`,
      title: `Filler ${index}`,
      noteType: "brand" as const,
      folderPath: "Other",
      bodyMd: "Filler",
      frontmatter: {},
      trustState: "approved" as const,
      tags: [],
      sourceRefs: [],
      updatedAt: "2026-05-24T00:00:00.000Z"
    }));
    const workspace: Workspace = {
      ...initialWorkspace,
      identityNoteId: "note-identity",
      soulNoteId: "note-soul",
      agentsNoteId: "note-agents",
      notes: [...fillerNotes, ...coreNotes]
    };

    expect(getPinnedContextNotes(workspace).slice(0, 3).map((note) => note.title)).toEqual(["AGENTS.md", "Filler 0", "Filler 1"]);

    const messages = buildAgentPolicyMessages({
      mode: "chat",
      userMessage: "What should I do today?",
      workspaceSnapshot: workspace
    });
    const payload = JSON.parse(messages[1].content);
    const noteTitles = payload.notes.map((note: { title: string }) => note.title);

    expect(messages[0].content).not.toContain("Approved IDENTITY.md:");
    expect(messages[0].content).not.toContain("Approved SOUL.md:");
    expect(messages[0].content).toContain("Approved AGENTS.md:");
    expect(messages[0].content).toContain("Call me Mina.");
    expect(messages[0].content).not.toContain("Folder routing context");
    expect(payload.folders).toEqual([]);
    expect(noteTitles[0]).toBe("AGENTS.md");
    expect(noteTitles).not.toContain("IDENTITY.md");
    expect(noteTitles).not.toContain("SOUL.md");
    expect(noteTitles).not.toContain("INDEX.md");
  });

  it("excludes exact OMR-003 smoke fixture notes from pinned prompt context", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      notes: [
        {
          id: "smoke-note",
          title: "OMR-003 working recall f79f6e33",
          noteType: "memory",
          folderPath: "Memory/OMR-003",
          bodyMd: "This smoke run nonce should not reach prompt context.",
          frontmatter: { source: "omr-003-smoke", trustState: "working" },
          trustState: "working",
          tags: ["memory", "working", "qmd-recall", "omr-003"],
          sourceRefs: [],
          updatedAt: "2026-06-30T00:00:00.000Z"
        },
        {
          id: "real-note",
          title: "Real rollout note",
          noteType: "memory",
          folderPath: "Memory/OMR-003",
          bodyMd: "Durable human-authored context.",
          frontmatter: { source: "manual" },
          trustState: "approved",
          tags: ["memory", "omr-003"],
          sourceRefs: [],
          updatedAt: "2026-06-30T00:00:00.000Z"
        }
      ]
    };

    expect(getPinnedContextNotes(workspace).map((note) => note.id)).toEqual(["real-note"]);
  });

  it("includes index and folders when policy needs note routing context", () => {
    const workspace = {
      ...initialWorkspace,
      noteFolders: [
        {
          id: "folder-sponsors",
          path: "Sponsors",
          role: "Sponsor work",
          routingGuidance: "Put sponsor facts here.",
          createdAt: "2026-05-24T00:00:00.000Z",
          createdBy: "agent" as const
        }
      ],
      notes: [
        {
          id: "note-user",
          title: "USER.md",
          noteType: "user" as const,
          folderPath: "Profile",
          bodyMd: "# USER.md\nCreator profile",
          frontmatter: {},
          trustState: "approved" as const,
          tags: [],
          sourceRefs: [],
          updatedAt: "2026-05-24T00:00:00.000Z"
        },
        {
          id: "note-index",
          title: "index.md",
          noteType: "index" as const,
          folderPath: "Profile",
          bodyMd: "# index.md\nFolder index",
          frontmatter: {},
          trustState: "approved" as const,
          tags: [],
          sourceRefs: [],
          updatedAt: "2026-05-24T00:00:00.000Z"
        }
      ]
    };

    const messages = buildAgentPolicyMessages({
      mode: "chat",
      userMessage: "Write this memory into the right note folder.",
      workspaceSnapshot: workspace
    });
    const payload = JSON.parse(messages[1].content);

    expect(messages[0].content).toContain("Folder routing context from index.md");
    expect(payload.folders).toHaveLength(1);
    expect(payload.notes.slice(0, 2).map((note: { title: string }) => note.title)).toEqual(["index.md"]);
    expect(buildSystemPrompt(workspace, true)).toContain("Sponsors: Sponsor work");
  });

  it("uses lean context for email triage without workspace notes or object arrays", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      noteFolders: [
        {
          id: "folder-private",
          path: "Private",
          role: "Private notes",
          routingGuidance: "PRIVATE_FOLDER_ROUTING_SHOULD_NOT_LEAK",
          createdBy: "agent"
        }
      ],
      notes: [
        {
          id: "note-identity",
          title: "IDENTITY.md",
          noteType: "identity",
          folderPath: "OpenClaw",
          bodyMd: "PRIVATE_IDENTITY_BODY_SHOULD_NOT_LEAK",
          frontmatter: {},
          trustState: "approved",
          tags: [],
          sourceRefs: [],
          updatedAt: "2026-05-24T00:00:00.000Z"
        },
        {
          id: "note-memory",
          title: "MEMORY.md",
          noteType: "memory",
          folderPath: "OpenClaw",
          bodyMd: "PRIVATE_MEMORY_BODY_SHOULD_NOT_LEAK",
          frontmatter: {},
          trustState: "approved",
          tags: [],
          sourceRefs: [],
          updatedAt: "2026-05-24T00:00:00.000Z"
        }
      ],
      canonicalMemoryEntries: [
        {
          id: "memory-entry-1",
          section: "durable_memory",
          bodyMd: "ACTIVE_CANONICAL_MEMORY_SHOULD_NOT_LEAK",
          normalizedKey: "active-canonical-memory",
          status: "active",
          confidence: "high",
          sensitivity: "normal",
          sourceType: "manual",
          sourceLabel: "manual",
          reason: "test",
          createdBy: "user",
          firstObservedAt: "2026-05-24T00:00:00.000Z",
          lastObservedAt: "2026-05-24T00:00:00.000Z",
          createdAt: "2026-05-24T00:00:00.000Z",
          updatedAt: "2026-05-24T00:00:00.000Z"
        }
      ],
      contacts: [{ id: "contact-1", label: "PRIVATE_CONTACT_SHOULD_NOT_LEAK" } as never],
      opportunities: [{ id: "opportunity-1", title: "PRIVATE_OPPORTUNITY_SHOULD_NOT_LEAK" } as never],
      tasks: [{ id: "task-1", title: "PRIVATE_TASK_SHOULD_NOT_LEAK" } as never],
      plans: [{ id: "plan-1", title: "PRIVATE_PLAN_SHOULD_NOT_LEAK" } as never],
      sessions: [{ id: "session-1", title: "PRIVATE_SESSION_SHOULD_NOT_LEAK" } as never],
      emailDrafts: [{ id: "draft-1", body: "PRIVATE_DRAFT_SHOULD_NOT_LEAK" } as never]
    };

    const payload = {
      mode: "triage_email_event" as const,
      userMessage: "Classify this inbound email.",
      workspaceSnapshot: workspace,
      inboundEmailEvent: {
        userId: "user-1",
        resendEmailId: "resend-message-1",
        routeKey: "route-1",
        messageId: "rfc-message-1",
        from: "sender@example.com",
        to: ["manager@example.com"],
        cc: [],
        bcc: [],
        subject: "Paid workshop request",
        text: "Can you send your rate card?",
        html: "<p>Can you send your rate card?</p>",
        references: [],
        receivedAt: "2026-07-04T00:00:00.000Z",
        attachments: [],
        verificationMatched: false
      },
      emailTriageLabels: [
        {
          id: "label-1",
          slug: "brand_deal",
          name: "Brand Deal",
          kind: "custom" as const,
          description: "Paid sponsorship or collaboration.",
          routingInstructions: "paid collaboration, sponsorship, rate card",
          counterexamples: "generic newsletter",
          applicationMode: "auto" as const,
          status: "active" as const,
          createdBy: "user" as const,
          isPinned: true,
          isHidden: false,
          showInUnfilteredInbox: true
        }
      ]
    };
    const messages = buildAgentPolicyMessages(payload);
    const combined = `${messages[0].content}\n${messages[1].content}`;
    const userPayload = JSON.parse(messages[1].content);

    expect(messages[0].content).toContain("email triage classifier");
    expect(messages[0].content).toContain("emailTriage");
    expect(messages[0].content).toContain("actionable_work");
    expect(userPayload).toEqual({
      mode: "triage_email_event",
      userMessage: "Classify this inbound email.",
      inboundEmailEvent: payload.inboundEmailEvent,
      emailTriageLabels: payload.emailTriageLabels
    });
    expect(combined).toContain("Can you send your rate card?");
    expect(combined).toContain("brand_deal");
    expect(combined).not.toContain("PRIVATE_IDENTITY_BODY_SHOULD_NOT_LEAK");
    expect(combined).not.toContain("PRIVATE_MEMORY_BODY_SHOULD_NOT_LEAK");
    expect(combined).not.toContain("ACTIVE_CANONICAL_MEMORY_SHOULD_NOT_LEAK");
    expect(combined).not.toContain("PRIVATE_FOLDER_ROUTING_SHOULD_NOT_LEAK");
    expect(combined).not.toContain("PRIVATE_CONTACT_SHOULD_NOT_LEAK");
    expect(combined).not.toContain("PRIVATE_OPPORTUNITY_SHOULD_NOT_LEAK");
    expect(combined).not.toContain("PRIVATE_TASK_SHOULD_NOT_LEAK");
    expect(combined).not.toContain("PRIVATE_PLAN_SHOULD_NOT_LEAK");
    expect(combined).not.toContain("PRIVATE_SESSION_SHOULD_NOT_LEAK");
    expect(combined).not.toContain("PRIVATE_DRAFT_SHOULD_NOT_LEAK");
  });

  it("does not include folder index context for email triage", () => {
    expect(shouldIncludeIndexContext({
      mode: "triage_email_event",
      userMessage: "Classify this email and route it.",
      workspaceSnapshot: {
        ...initialWorkspace,
        pendingMutations: [{ kind: "create_note" } as never]
      }
    })).toBe(false);
  });

  it("parses bounded category-intent compiler and evaluator responses", () => {
    const compiled = parseAgentResponse(JSON.stringify({
      reply: "Compiled.",
      citations: [],
      proposedMutations: [],
      emailLabelIntentProposal: {
        clauses: [{
          conditions: [{ type: "authenticated_domain_family", value: "example.edu" }],
          semanticCondition: "Faculty and research administration"
        }],
        vetoes: [],
        semanticRemainder: "Faculty and research administration",
        explanation: ["Authenticated university sender plus administrative meaning."]
      }
    }));
    const evaluated = parseAgentResponse(JSON.stringify({
      reply: "Matched.",
      citations: [],
      proposedMutations: [],
      emailLabelIntentMatch: { matched: true, confidence: 0.92, reason: "Research administration message." }
    }));

    expect(compiled.emailLabelIntentProposal?.hardGroups[0]?.conditions[0]).toEqual({
      type: "authenticated_domain_family",
      value: "example.edu"
    });
    expect(compiled.emailLabelIntentProposal?.clauses?.[0]).toEqual({
      conditions: [{ type: "authenticated_domain_family", value: "example.edu" }],
      semanticCondition: "Faculty and research administration"
    });
    expect(evaluated.emailLabelIntentMatch).toEqual({ matched: true, confidence: 0.92, reason: "Research administration message." });
  });

  it("normalizes approval-first email category refinements", () => {
    const parsed = parseAgentResponse(JSON.stringify({
      reply: "I prepared a safer matching change.",
      citations: [],
      proposedMutations: [],
      emailLabelRefinementProposal: {
        plainLanguageChanges: ["Exclude alumni newsletters from Hollin."],
        definitionPatch: {
          definition: "Authenticated Hollin University mail, excluding alumni newsletters.",
          counterexamples: "Alumni newsletters"
        },
        ruleChanges: [
          { action: "disable", ruleId: "rule-1", summary: "Disable the broad Hollin sender rule." },
          { action: "create", condition: { type: "list_id", value: "faculty.hollin.jp" }, summary: "Match the faculty mailing list." }
        ],
        sourceMessageChange: { action: "remove", reason: "This alumni newsletter should not be in the category." },
        warnings: []
      }
    }));

    expect(parsed.emailLabelRefinementProposal).toMatchObject({
      definitionPatch: { counterexamples: "Alumni newsletters" },
      ruleChanges: [
        { action: "disable", ruleId: "rule-1" },
        { action: "create", condition: { type: "list_id", value: "faculty.hollin.jp" } }
      ],
      sourceMessageChange: { action: "remove" }
    });
  });

  it("normalizes Manager category proposals to automatic unpinned categories without priority", () => {
    const parsed = parseAgentResponse(JSON.stringify({
      reply: "I prepared the category.", citations: [], proposedMutations: [],
      emailLabelProposal: {
        name: "Clients", definition: "Client and account mail", applicationMode: "manual",
        defaultPriority: "high", isPinned: true, confidence: 0.9, reason: "Requested."
      }
    }));

    expect(parsed.emailLabelProposal).toEqual({
      name: "Clients",
      description: "Client and account mail",
      routingInstructions: "Client and account mail",
      counterexamples: "",
      applicationMode: "auto",
      confidence: 0.9,
      reason: "Requested."
    });
  });

  it("asks Manager for only a category name and definition", () => {
    const messages = buildAgentPolicyMessages({
      mode: "propose_email_label",
      userMessage: "Create a Clients category for client and account mail.",
      workspaceSnapshot: initialWorkspace
    });
    const prompt = messages.map((message) => message.content).join("\n");
    expect(prompt).toContain('"definition":string');
    expect(prompt).not.toContain('"applicationMode"');
    expect(prompt).not.toContain('"defaultPriority"');
    expect(prompt).not.toContain('"isPinned"');
  });

  it("parses JSON responses and tool calls into approval-first mutations", () => {
    const parsed = parseAgentResponse(
      JSON.stringify({
        reply: "Drafted for approval.",
        citations: [],
        proposedMutations: [
          {
            id: "note-approval",
            kind: "create_note",
            title: "Client note",
            folderPath: "Clients",
            noteType: "person",
            bodyMd: "Client context"
          }
        ],
        memoryWrites: [{ bodyMd: "Remember this.", evidenceQuote: "Remember this" }],
        emailDraft: {
          summary: "Summary",
          suggestedReply: "Reply",
          actionItems: ["Review"]
        }
      })
    );
    const toolMutations = mutationsFromToolCalls([
      {
        function: {
          name: "propose_workspace_object",
          arguments: JSON.stringify({
            action: "create_task",
            payload: {
              title: "Follow up",
              status: "open"
            }
          })
        }
      }
    ]);

    expect(parsed.reply).toBe("Drafted for approval.");
    expect(parsed.proposedMutations[0]?.kind).toBe("create_note");
    expect(parsed.memoryWrites?.[0]?.bodyMd).toBe("Remember this.");
    expect(parsed.emailDraft?.suggestedReply).toBe("Reply");
    expect(toolMutations).toEqual([
      {
        id: expect.stringMatching(/^tool-/),
        kind: "create_task",
        task: {
          title: "Follow up",
          status: "open"
        }
      }
    ]);
  });

  it("normalizes connect-email setup actions for chat buttons", () => {
    const parsed = normalizeAgentResponse({
      reply: "Connect email so I can triage your inbox.",
      citations: [],
      proposedMutations: [],
      setupAction: {
        kind: "connect_email",
        label: "Open email setup",
        provider: "gmail"
      }
    });

    expect(parsed.setupAction).toEqual({
      kind: "connect_email",
      label: "Open email setup",
      provider: "gmail"
    });
  });

  it("drops unsupported setup actions", () => {
    const parsed = normalizeAgentResponse({
      reply: "No setup.",
      citations: [],
      proposedMutations: [],
      setupAction: {
        kind: "connect_calendar",
        provider: "gmail"
      } as never
    });

    expect(parsed.setupAction).toBeUndefined();
  });

  it("normalizes strict email workspace proposal results", () => {
    const parsed = parseAgentResponse(
      JSON.stringify({
        reply: "Workspace proposals ready.",
        citations: [],
        proposedMutations: [],
        emailWorkspaceProposal: {
          packetTitle: "Turn partnership email into work",
          summary: "Paid collaboration inquiry.",
          reason: "The email has durable commercial context.",
          confidence: 0.91,
          existingMatches: [
            { objectType: "relationship", objectId: "contact-1", matchReason: "Exact sender email" },
            { objectType: "bad", objectId: "x", matchReason: "ignored" }
          ],
          proposals: [
            {
              id: "rel",
              kind: "relationship",
              reason: "Important counterpart.",
              evidence: ["Sender address", 4],
              relationship: { label: "Kyoto Studio" }
            },
            {
              id: "bad",
              kind: "unsupported",
              reason: "ignored",
              evidence: []
            }
          ]
        }
      })
    );

    expect(parsed.emailWorkspaceProposal).toMatchObject({
      packetTitle: "Turn partnership email into work",
      confidence: 0.91,
      existingMatches: [{ objectType: "relationship", objectId: "contact-1", matchReason: "Exact sender email" }],
      proposals: [
        {
          id: "rel",
          kind: "relationship",
          evidence: ["Sender address"],
          relationship: { label: "Kyoto Studio" }
        }
      ]
    });
  });

  it("normalizes email triage results with a required disposition", () => {
    const parsed = parseAgentResponse(
      JSON.stringify({
        reply: "Triage complete.",
        citations: [],
        proposedMutations: [],
        emailTriage: {
          queue: "fyi",
          priority: "low",
          disposition: "inbox",
          topicSlugs: [],
          customLabelSlugs: [],
          flags: [],
          confidence: 0.82,
          reason: "Generic newsletter without work relevance.",
          summary: "Newsletter",
          suggestedAction: "Return to Important if action is needed."
        }
      })
    );

    expect(parsed.emailTriage).toMatchObject({
      queue: "fyi",
      priority: "low",
      disposition: "inbox",
      topicSlugs: [],
      customLabelSlugs: [],
      flags: []
    });
  });

  it("forces contradictory no-action bulk triage into FYI", () => {
    const parsed = parseAgentResponse(
      JSON.stringify({
        reply: "Triage complete.",
        citations: [],
        proposedMutations: [],
        emailTriage: {
          relevance: "generic_bulk",
          action: "none",
          queue: "review",
          priority: "high",
          disposition: "archived",
          topicSlugs: ["opportunity", "issue_support"],
          customLabelSlugs: [],
          flags: ["deadline", "risk"],
          dueAt: "2026-06-29T00:00:00.000Z",
          reason: "Generic newsletter without work relevance.",
          summary: "Newsletter",
          suggestedAction: "Review later."
        }
      })
    );

    expect(parsed.emailTriage).toMatchObject({
      relevance: "generic_bulk",
      action: "none",
      queue: "fyi",
      priority: "low",
      disposition: "inbox",
      flags: []
    });
    expect(parsed.emailTriage?.dueAt).toBeUndefined();
  });

  it("keeps unrelated no-action mail archived", () => {
    const parsed = parseAgentResponse(
      JSON.stringify({
        reply: "Triage complete.",
        citations: [],
        proposedMutations: [],
        emailTriage: {
          relevance: "unrelated",
          action: "none",
          queue: "review",
          priority: "high",
          disposition: "inbox",
          topicSlugs: [],
          customLabelSlugs: [],
          flags: ["risk"],
          reason: "Unrelated personal mail.",
          summary: "Unrelated note",
          suggestedAction: "No action needed."
        }
      })
    );

    expect(parsed.emailTriage).toMatchObject({
      relevance: "unrelated",
      action: "none",
      queue: "fyi",
      priority: "low",
      disposition: "archived",
      flags: []
    });
  });

  it("normalizes work-oriented triage relevance and legacy business aliases", () => {
    const workAction = parseAgentResponse(
      JSON.stringify({
        reply: "Triage complete.",
        citations: [],
        proposedMutations: [],
        emailTriage: {
          relevance: "actionable_work",
          action: "do",
          topicSlugs: ["operations"],
          customLabelSlugs: [],
          flags: ["deadline"],
          reason: "Working hours must be submitted.",
          summary: "TA working-hours input is due.",
          suggestedAction: "Submit working hours."
        }
      })
    );
    const legacyAlias = parseAgentResponse(
      JSON.stringify({
        reply: "Triage complete.",
        citations: [],
        proposedMutations: [],
        emailTriage: {
          relevance: "actionable_business",
          action: "decide",
          topicSlugs: [],
          customLabelSlugs: [],
          flags: [],
          reason: "Legacy model vocabulary.",
          summary: "Needs a decision.",
          suggestedAction: "Review it."
        }
      })
    );

    expect(workAction.emailTriage).toMatchObject({
      relevance: "actionable_work",
      queue: "to_do",
      priority: "medium",
      disposition: "inbox"
    });
    expect(legacyAlias.emailTriage).toMatchObject({
      relevance: "actionable_work",
      queue: "review",
      disposition: "inbox"
    });
  });

  it("rejects email triage results with missing or invalid disposition", () => {
    const missingDisposition = parseAgentResponse(
      JSON.stringify({
        reply: "Triage complete.",
        citations: [],
        proposedMutations: [],
        emailTriage: {
          queue: "fyi",
          priority: "low",
          topicSlugs: [],
          customLabelSlugs: [],
          flags: [],
          reason: "Missing disposition.",
          summary: "Newsletter",
          suggestedAction: "Return to Important if action is needed."
        }
      })
    );
    const invalidDisposition = parseAgentResponse(
      JSON.stringify({
        reply: "Triage complete.",
        citations: [],
        proposedMutations: [],
        emailTriage: {
          queue: "fyi",
          priority: "low",
          disposition: "later",
          topicSlugs: [],
          customLabelSlugs: [],
          flags: [],
          reason: "Invalid disposition.",
          summary: "Newsletter",
          suggestedAction: "Return to Important if action is needed."
        }
      })
    );

    expect(missingDisposition.emailTriage).toBeUndefined();
    expect(invalidDisposition.emailTriage).toBeUndefined();
  });

  it("normalizes email summary reports from agent responses", () => {
    const parsed = parseAgentResponse(
      JSON.stringify({
        reply: "Generated the email summary.",
        citations: [],
        proposedMutations: [],
        emailSummaryReport: {
          title: "Today",
          windowLabel: "Last 7 days",
          generatedAt: "2026-06-03T00:00:00.000Z",
          overview: "Three messages need attention.",
          groups: [
            {
              id: "needs_reply",
              label: "Needs reply",
              summary: "Client follow-ups.",
              priority: "high",
              items: [
                {
                  id: "message-1",
                  fromEmail: "client@example.com",
                  subject: "Booking",
                  topic: "June shoot",
                  summary: "Asked for availability.",
                  status: "needs_reply",
                  receivedAt: "2026-06-02T00:00:00.000Z",
                  draftId: "draft-1",
                  suggestedAction: "Reply today"
                }
              ]
            }
          ]
        }
      })
    );

    expect(parsed.emailSummaryReport?.groups[0]?.label).toBe("Needs reply");
    expect(parsed.emailSummaryReport?.groups[0]?.items[0]?.suggestedAction).toBe("Reply today");
  });

  it("strips markdown code fences around a JSON response before parsing", () => {
    const fenced = [
      "```json",
      JSON.stringify({
        reply: "Wrapped in a fence.",
        citations: ["bootstrapAnswers.creatorProfile"],
        proposedMutations: []
      }),
      "```"
    ].join("\n");

    const parsed = parseAgentResponse(fenced);

    expect(parsed.reply).toBe("Wrapped in a fence.");
    expect(parsed.citations).toEqual(["bootstrapAnswers.creatorProfile"]);
  });

  it("unwraps fenced JSON returned inside the reply field", () => {
    const nested = JSON.stringify({
      reply: [
        "```json",
        JSON.stringify({
          reply: "Nested manager reply.",
          citations: ["notes.USER.md"],
          proposedMutations: [],
          memoryWrites: [{ bodyMd: "Remember the nested reply was normalized.", evidenceQuote: "nested reply was normalized" }]
        }),
        "```"
      ].join("\n"),
      citations: [],
      proposedMutations: []
    });

    const parsed = parseAgentResponse(nested);

    expect(parsed.reply).toBe("Nested manager reply.");
    expect(parsed.citations).toEqual(["notes.USER.md"]);
    expect(parsed.memoryWrites?.[0]?.bodyMd).toBe("Remember the nested reply was normalized.");
  });

  it("extracts the first JSON object when the model wraps its reply in prose", () => {
    const wrapped = [
      "Here is the response:",
      JSON.stringify({
        reply: "Extracted from prose.",
        citations: [],
        proposedMutations: []
      })
    ].join(" ");

    const parsed = parseAgentResponse(wrapped);

    expect(parsed.reply).toBe("Extracted from prose.");
  });

  it("creates goal-aware fallback bootstrap mutations from policy", () => {
    const mutations = fallbackBootstrapMutations({
      ...initialWorkspace,
      bootstrapAnswers: {
        ...initialWorkspace.bootstrapAnswers,
        tone: "warm",
        workflowStyle: "async",
        folderPreference: "OpenClaw",
        agentName: "Mina",
        agentNameCustom: "",
        voicePreset: "warm_friend",
        voiceInstructions: "",
        creatorProfile: {
          creatorType: "Consultant",
          channels: ["email"],
          contentOrOffer: "Strategy calls",
          audience: "Founders",
          goals: ["book_clients", "custom"],
          customGoal: "Keep VIP clients warm",
          revenueModels: ["client_services"],
          importantRelationships: "VIP clients",
          boundariesAndPreferences: "No unpaid calls"
        }
      }
    });

    expect(mutations.map((mutation) => mutation.title)).toEqual(["AGENTS.md"]);
    expect(mutations.find((mutation) => mutation.title === "AGENTS.md")?.bodyMd).toContain("Track inquiries");
    expect(mutations.find((mutation) => mutation.title === "AGENTS.md")?.bodyMd).not.toContain("## Routines");
    expect(mutations.find((mutation) => mutation.title === "HEARTBEAT.md")).toBeUndefined();
  });

  it("emits Chinese bootstrap notes when locale is zh-CN, preserving canonical filenames", () => {
    const mutations = fallbackBootstrapMutations({
      ...initialWorkspace,
      bootstrapAnswers: {
        ...initialWorkspace.bootstrapAnswers,
        tone: "warm",
        workflowStyle: "async",
        folderPreference: "OpenClaw",
        agentName: "Mina",
        agentNameCustom: "",
        voicePreset: "warm_friend",
        voiceInstructions: "",
        creatorProfile: {
          creatorType: "Consultant",
          channels: ["email"],
          contentOrOffer: "Strategy calls",
          audience: "Founders",
          goals: ["book_clients"],
          customGoal: "",
          revenueModels: ["client_services"],
          importantRelationships: "VIP clients",
          boundariesAndPreferences: "No unpaid calls"
        }
      }
    }, "zh-CN");

    const titles = mutations.map((mutation) => mutation.title);
    expect(titles).toEqual(["AGENTS.md"]);

    const agents = mutations.find((mutation) => mutation.title === "AGENTS.md")?.bodyMd ?? "";

    expect(agents).toMatch(/[一-鿿]/);
    expect(agents).toContain("## User profile");
  });

  it("emits English bootstrap notes when locale is en or omitted", () => {
    const mutations = fallbackBootstrapMutations({
      ...initialWorkspace,
      bootstrapAnswers: {
        ...initialWorkspace.bootstrapAnswers,
        tone: "warm",
        workflowStyle: "async",
        folderPreference: "OpenClaw",
        agentName: "Mina",
        agentNameCustom: "",
        voicePreset: "warm_friend",
        voiceInstructions: "",
        creatorProfile: {
          creatorType: "Consultant",
          channels: ["email"],
          contentOrOffer: "Strategy calls",
          audience: "Founders",
          goals: ["book_clients"],
          customGoal: "",
          revenueModels: ["client_services"],
          importantRelationships: "VIP clients",
          boundariesAndPreferences: "No unpaid calls"
        }
      }
    });

    const agents = mutations.find((mutation) => mutation.title === "AGENTS.md")?.bodyMd ?? "";
    expect(agents).toContain("personal assistant for work and everyday life");
  });

  it("keeps agent names separate from personality behavior", () => {
    const mutations = fallbackBootstrapMutations({
      ...initialWorkspace,
      bootstrapAnswers: {
        ...initialWorkspace.bootstrapAnswers,
        tone: "direct",
        workflowStyle: "async",
        folderPreference: "OpenClaw",
        agentName: "custom",
        agentNameCustom: "Kei",
        voicePreset: "sharp_manager",
        voiceInstructions: "Push back when partnership terms are vague."
      }
    });
    const agentsMd = mutations.find((mutation) => mutation.title === "AGENTS.md");

    expect(agentsMd?.bodyMd).toContain("- Name: Alba");
    expect(agentsMd?.bodyMd).toContain("Use short, plain sentences.");
    expect(agentsMd?.bodyMd).toContain("Push back when partnership terms are vague.");
    expect(agentsMd?.bodyMd).not.toContain("Additional user instructions");
    expect(agentsMd?.bodyMd).not.toContain("Commercial manager");
    expect(agentsMd?.bodyMd).not.toContain("Agent voice preset");
  });
  it("uses the current saved tone for Manager chat", () => {
    const messages = buildAgentPolicyMessages({
      mode: "chat",
      userMessage: "What changed?",
      workspaceSnapshot: {
        ...initialWorkspace,
        bootstrapAnswers: { ...initialWorkspace.bootstrapAnswers!, voicePreset: "sharp_manager" },
      },
    });
    expect(messages[0].content).toContain("Use short, plain sentences.");
    expect(messages[0].content).toContain("supersedes any older preset description in AGENTS.md");
    expect(messages[0].content).toContain("email drafting preferences for text written on their behalf");
  });

  it("passes server-selected email chat context with evidence-bound policy", () => {
    const emailChatContext = {
      requested: true as const,
      status: "ready" as const,
      windowLabel: "Last 7 days",
      scopeLabel: "Hollin",
      messageCount: 1,
      messages: [{
        messageId: "mail-1",
        sender: "Professor <prof@example.com>",
        subject: "Seminar",
        receivedAt: "2026-08-07T00:00:00.000Z",
        categoryNames: ["Hollin"],
        bodyExcerpt: "Read the proposal.",
        bodyTruncated: false
      }]
    };
    const messages = buildAgentPolicyMessages({
      mode: "chat",
      userMessage: "Summarize my recent Hollin emails",
      workspaceSnapshot: initialWorkspace,
      emailChatContext
    });
    const payload = JSON.parse(messages[1].content);

    expect(payload.emailChatContext).toEqual(emailChatContext);
    expect(messages[0].content).toContain("emailChatContext is private, server-authoritative source material");
    expect(messages[0].content).toContain("Do not reproduce a whole email");
  });
});

it("includes selected message as quoted context in the runtime prompt",()=>{
 const selectedMessageContext={messageId:"old",role:"assistant" as const,body:"Previously saved answer"};
 const messages=buildAgentPolicyMessages({mode:"chat",userMessage:"Explain this",workspaceSnapshot:initialWorkspace,selectedMessageContext});
 expect(messages[0].content).toContain("quoted conversation reference material");expect(JSON.parse(messages[1].content).selectedMessageContext).toEqual(selectedMessageContext);
});

describe("generated conversation titles", () => {
  it("retains the runtime title through response parsing", () => {
    expect(parseAgentResponse(JSON.stringify({ reply: "Ready", conversationTitle: "RA contract hours", citations: [], proposedMutations: [] })).conversationTitle).toBe("RA contract hours");
  });
});
it.each([
 {id:"event",kind:"create_calendar_item"},
 {id:"event",kind:"create_calendar_item",title:"Club",startsAt:"2026-11-04T08:00:00Z"},
 {id:"event",kind:"create_calendar_item",calendarItem:{title:"Club",kind:"other"}},
 {id:"event",kind:"update_calendar_item",calendarItemId:"event-id"},
])("rejects incomplete calendar mutations before persistence: %j", mutation => {
 const raw=JSON.stringify({reply:"Calendar events ready",citations:[],proposedMutations:[mutation]});
 expect(isValidAgentWorkflowOutput("chat",raw)).toBe(false);
 expect(parseAgentResponse(raw).proposedMutations).toEqual([]);
});
it("accepts a complete four-session calendar payload without inventing missing durations", () => {
 const mutations=[4,11,18,25].map(day=>({id:`club-${day}`,kind:"create_calendar_item",calendarItem:{title:"English Chat Club",kind:"other",startsAt:`2026-11-${String(day).padStart(2,"0")}T17:00:00+09:00`}}));
 const raw=JSON.stringify({reply:"Ready",citations:[],proposedMutations:mutations});
 expect(isValidAgentWorkflowOutput("chat",raw)).toBe(true);
 expect(parseAgentResponse(raw).proposedMutations).toEqual(mutations);
});
it("accepts an inclusive single-day all-day calendar event", () => {
 const mutation={id:"all-day",kind:"create_calendar_item",calendarItem:{title:"Conference",kind:"other",startsAt:"2026-11-04T12:00:00Z",endsAt:"2026-11-04T12:00:00Z",allDay:true}};
 expect(isValidAgentWorkflowOutput("chat",JSON.stringify({reply:"Ready",proposedMutations:[mutation]}))).toBe(true);
});
it("preserves supported note and affiliation edits instead of silently dropping them", () => {
 const mutations=[{id:"note-edit",kind:"update_note",noteId:"note",patch:{bodyMd:"Revised"}},{id:"affiliation",kind:"update_affiliation",affiliationId:"affiliation",patch:{title:"Researcher"}}];
 expect(parseAgentResponse(JSON.stringify({reply:"Ready",citations:[],proposedMutations:mutations})).proposedMutations).toEqual(mutations);
});
