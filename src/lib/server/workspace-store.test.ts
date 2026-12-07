import { describe, expect, it, vi } from "vitest";
import { initialWorkspace } from "@/lib/sample-workspace";
import { DEFAULT_ONBOARDING_TODOS } from "@/lib/onboarding-defaults";
import type { ProposedWorkspaceMutation } from "@/lib/types";
import { removeLegacyDemoWorkspaceData } from "@/lib/legacy-demo-cleanup";
import {
  buildWorkspaceFromRows,
  type WorkspaceRows,
  appendChatMessage,
  claimAgentChatTurn,
  createInitialWorkspaceRows,
  finalizeAgentChatTurn,
  workspaceSettingsFromWorkspace
} from "./workspace-store";
import { reviewPacketFromRows } from "./review-store";
import { applyWorkspaceMutationToRows } from "./workspace-mutation-store";

const userId = "00000000-0000-0000-0000-000000000001";
const now = "2026-05-26T00:00:00.000Z";

const baseSettings = {
  user_id: userId,
  onboarding_complete: true,
  bootstrap_step: "personalization",
  bootstrap_answers: null,
  identity_note_id: null,
  soul_note_id: null,
  agents_note_id: null,
  locale_preference: null
};

describe("workspace store mapping", () => {
  it("hydrates Gmail OAuth status from the email connector records", () => {
    const workspace = buildWorkspaceFromRows({
      settings: baseSettings,
      connectors: [
        {
          id: "connector-gmail",
          kind: "gmail",
          label: "Gmail",
          status: "not_connected",
          enabled_permissions: ["email_summary"],
          available_permissions: ["email_polling", "email_summary"]
        }
      ],
      emailConnectors: [
        {
          provider: "gmail",
          from_email: "creator@gmail.com",
          auth_method: "oauth",
          status: "configured"
        }
      ],
      emailRoute: {
        agent_email: "manager@example.com",
        route_key: "route-key",
        forwarding_verified: false,
        verification_token: "verification-token"
      },
      noteFolders: [],
      notes: [],
      sourceRefs: [],
      noteSourceRefs: [],
      sessions: [],
      sessionItems: [],
      memoryCandidates: [],
      memoryFacts: [],
      pendingMutations: []
    });

    expect(workspace.connectors.find((connector) => connector.kind === "gmail")).toMatchObject({
      status: "connected",
      email: "creator@gmail.com",
      emailAuthMethod: "oauth"
    });
    expect(workspace.emailRoute).toMatchObject({ agentEmail: "manager@example.com", forwardingVerified: false });
  });

  it("builds a workspace from tenant-owned relational rows", () => {
    const workspace = buildWorkspaceFromRows({
      settings: {
        user_id: userId,
        onboarding_complete: true,
        bootstrap_step: "personalization",
        bootstrap_answers: { agentName: "Mina" },
        identity_note_id: "note-identity",
        soul_note_id: null,
        agents_note_id: null,
        locale_preference: null
      },
      connectors: [
        {
          id: "connector-gmail",
          kind: "gmail",
          label: "Gmail",
          status: "not_connected",
          enabled_permissions: ["email_summary"],
          available_permissions: ["email_polling", "email_summary"],
          metadata: { description: "Gmail connector" }
        }
      ],
      noteFolders: [{ id: "folder-1", path: "Sponsors", created_by: "user", metadata: { role: "Deals" } }],
      notes: [
        {
          id: "note-identity",
          folder_path: "Profile",
          title: "identity.md",
          note_type: "identity",
          body_md: "# Identity",
          frontmatter_json: { owner: "agent" },
          trust_state: "approved",
          tags: ["profile"],
          updated_at: now
        }
      ],
      sourceRefs: [
        {
          id: "source-1",
          source_type: "chat",
          label: "Chat",
          excerpt: "Saved fact",
          captured_at: now
        }
      ],
      noteSourceRefs: [{ note_id: "note-identity", source_ref_id: "source-1" }],
      sessions: [
        {
          id: "session-1",
          kind: "daily_briefing",
          title: "Daily",
          description: "Daily summary",
          status: "monitoring",
          updated_at: now
        }
      ],
      sessionItems: [
        {
          id: "item-1",
          session_id: "session-1",
          title: "Reply",
          detail: "Needs reply",
          status: "waiting_to_reply",
          source_ref_ids: ["source-1"],
          updated_at: now
        }
      ],
      memoryCandidates: [],
      memoryFacts: [],
      contacts: [
        {
          id: "contact-1",
          label: "Aki Studio",
          localized_labels: {en:"Aki Studio",ja:"アキスタジオ"},
          kind: "client",
          email: "aki@example.com",
          organization: "Aki Studio",
          relationship_to_user: "Workshop collaborator",
          phone: "+81 90 0000 0000",
          location: "Tokyo, Japan",
          status: "active",
          notes: "Prefers morning calls",
          updated_at: now
        }
      ],
      opportunities: [
        {
          id: "opportunity-1",
          title: "Spring workshop",
          kind: "booking",
          contact_id: "contact-1",
          status: "open",
          value_label: "$2,000",
          deadline_at: now,
          notes: "Confirm venue",
          updated_at: now
        }
      ],
      tasks: [
        {
          id: "task-1",
          title: "Send workshop quote",
          status: "open",
          source_type: "opportunity",
          source_id: "opportunity-1",
          due_at: now,
          updated_at: now
        }
      ],
      calendarItems: [
        {
          id: "calendar-1",
          title: "Workshop call",
          kind: "call",
          starts_at: now,
          ends_at: now,
          source_type: "opportunity",
          source_id: "opportunity-1",
          updated_at: now
        }
      ],
      plans: [
        {
          id: "plan-1",
          title: "Workshop pipeline",
          kind: "client_pipeline",
          status: "active",
          goal_ids: ["book_clients"],
          summary: "Fill two spring workshops",
          updated_at: now
        }
      ],
      pendingMutations: []
    });

    expect(workspace.onboardingComplete).toBe(true);
    expect(workspace.identityNoteId).toBe("note-identity");
    expect(workspace.notes[0].sourceRefs[0].id).toBe("source-1");
    expect(workspace.sessions[0].items[0].title).toBe("Reply");
    expect(workspace.connectors[0].description).toBe("Gmail connector");
    expect(workspace.contacts[0].label).toBe("Aki Studio");
    expect(workspace.contacts[0].localizedLabels).toEqual({en:"Aki Studio",ja:"アキスタジオ"});
    expect(workspace.contacts[0]).toMatchObject({
      relationshipToUser: "Workshop collaborator",
      phone: "+81 90 0000 0000",
      location: "Tokyo, Japan",
    });
    expect(workspace.opportunities[0].contactId).toBe("contact-1");
    expect(workspace.tasks[0].sourceId).toBe("opportunity-1");
    expect(workspace.calendarItems[0].title).toBe("Workshop call");
    expect(workspace.plans[0].goalIds).toEqual(["book_clients"]);
  });

  it("creates seed rows from the sample workspace for a specific tenant", () => {
    const rows = createInitialWorkspaceRows(userId, initialWorkspace, now);

    expect(rows.settings.user_id).toBe(userId);
    expect(rows.notes).toHaveLength(0);
    expect(rows.noteFolders).toHaveLength(0);
    expect(rows.memoryCandidates).toHaveLength(0);
    expect(rows.memoryFacts).toHaveLength(0);
    expect(rows.chatMessages).toHaveLength(0);
    expect(rows.contacts).toHaveLength(0);
    expect(rows.opportunities).toHaveLength(0);
    expect(rows.tasks).toHaveLength(0);
    expect(rows.calendarItems).toHaveLength(0);
    expect(rows.plans).toHaveLength(0);
    expect(rows.proposalBatches).toHaveLength(0);
    expect(rows.objectSourceRefs).toHaveLength(0);
    expect(rows.projectMilestones).toHaveLength(0);
    expect(rows.connectors.map((connector) => connector.user_id)).toEqual(
      Array(initialWorkspace.connectors.length).fill(userId)
    );
  });

  it("hydrates managed workspace proposal metadata, source links, and project milestones", () => {
    const rows = {
      settings: {
        user_id: userId,
        onboarding_complete: true,
        bootstrap_step: "personalization",
        bootstrap_answers: null,
        identity_note_id: null,
        soul_note_id: null,
        agents_note_id: null,
        locale_preference: null
      },
      connectors: [],
      noteFolders: [],
      notes: [],
      sourceRefs: [],
      noteSourceRefs: [],
      sessions: [],
      sessionItems: [],
      memoryCandidates: [],
      memoryFacts: [],
      contacts: [
        {
          id: "contact-1",
          label: "Aki Studio",
          kind: "partner",
          email: "Aki@Example.com",
          organization: "Aki Studio",
          status: "active",
          notes: "Long-running collaborator",
          entity_type: "organization",
          primary_email_normalized: "aki@example.com",
          importance: "high",
          relationship_summary: "Commercial partner for workshops.",
          last_interaction_at: now,
          next_follow_up_at: "2026-05-27T00:00:00.000Z",
          updated_at: now
        }
      ],
      opportunities: [
        {
          id: "opportunity-1",
          title: "Kyoto workshop",
          kind: "booking",
          contact_id: "contact-1",
          status: "open",
          stage: "negotiating",
          value_label: "About 2500 USD",
          value_amount: 2500,
          value_currency: "USD",
          deadline_at: "2026-06-01T00:00:00.000Z",
          next_action: "Send revised rate card",
          next_action_due_at: "2026-05-28T00:00:00.000Z",
          decision_at: "2026-06-03T00:00:00.000Z",
          risk_summary: "Usage rights are not clear.",
          last_activity_at: now,
          is_paused: false,
          notes: "Potential workshop booking.",
          updated_at: now
        }
      ],
      tasks: [
        {
          id: "task-1",
          title: "Send revised rate card",
          status: "waiting",
          priority: "high",
          owner: "manager",
          source_type: "opportunity",
          source_id: "opportunity-1",
          project_id: "plan-1",
          opportunity_id: "opportunity-1",
          contact_id: "contact-1",
          source_email_message_id: "message-1",
          source_proposal_batch_id: "batch-1",
          due_at: "2026-05-28T00:00:00.000Z",
          blocked_reason: "Waiting on rate-card update.",
          updated_at: now
        }
      ],
      calendarItems: [
        {
          id: "calendar-1",
          title: "Workshop call",
          kind: "call",
          starts_at: "2026-05-29T10:00:00.000Z",
          ends_at: "2026-05-29T10:30:00.000Z",
          all_day: false,
          location: "Zoom",
          external_event_id: "calendar-event-1",
          notes: "Prep terms first.",
          source_type: "opportunity",
          source_id: "opportunity-1",
          updated_at: now
        }
      ],
      plans: [
        {
          id: "plan-1",
          title: "Kyoto workshop delivery",
          kind: "client_pipeline",
          status: "planned",
          goal_ids: ["book_clients"],
          summary: "Deliver the confirmed workshop.",
          outcome: "Run the workshop and send follow-up assets.",
          target_at: "2026-06-30T00:00:00.000Z",
          progress_percent: 25,
          opportunity_id: "opportunity-1",
          next_action_task_id: "task-1",
          project_version: 1,
          updated_at: now
        }
      ],
      proposalBatches: [
        {
          id: "batch-1",
          source_type: "email",
          source_message_id: "message-1",
          title: "Turn Kyoto workshop inquiry into managed work",
          summary: "Potential paid workshop.",
          reason: "Commercial ask with a deadline.",
          confidence: 0.91,
          canonical_identity_key: "workshop-rate-card",
          primary_item_kind: "create_task",
          topic_key: "task:rate-card",
          proposal_revision: 3,
          canonicalized_at: now,
          user_edited_fields: ["title"],
          dedupe_key: "email:message-1:v1",
          status: "pending",
          created_at: now,
          updated_at: now
        },
        {
          id: "batch-empty",
          source_type: "email",
          source_message_id: "message-empty",
          title: "Empty pending packet",
          summary: "Runtime returned only a summary.",
          reason: "No concrete mutations were stored.",
          confidence: 0.4,
          dedupe_key: "email:message-empty:v1",
          status: "pending",
          created_at: now,
          updated_at: now
        },
        {
          id: "batch-rejected",
          source_type: "email",
          source_message_id: "message-rejected",
          title: "Rejected packet",
          summary: "Resolved packet history.",
          reason: "User rejected the packet.",
          confidence: 0.4,
          dedupe_key: "email:message-rejected:v1",
          status: "rejected",
          created_at: now,
          updated_at: now,
          resolved_at: now
        }
      ],
      objectSourceRefs: [
        {
          id: "source-link-1",
          object_type: "relationship",
          object_id: "contact-1",
          email_message_id: "message-1",
          proposal_batch_id: "batch-1",
          relation: "origin",
          created_at: now
        }
      ],
      projectMilestones: [
        {
          id: "milestone-1",
          project_id: "plan-1",
          title: "Finalize workshop terms",
          status: "open",
          sort_order: 1,
          updated_at: now
        }
      ],
      pendingMutations: [
        {
          id: "mutation-task",
          kind: "create_task",
          payload: {
            id: "mutation-task",
            kind: "create_task",
            task: {
              title: "Send revised rate card",
              status: "open"
            }
          },
          proposal_batch_id: "batch-1",
          sequence_no: 3,
          dedupe_key: "task:message-1:rate-card",
          reason: "Explicit reply action.",
          evidence_json: ["Please send your rate card by Friday."],
          confidence: 0.88,
          depends_on_mutation_ids: ["mutation-contact"],
          selected: false
        }
      ]
    } satisfies WorkspaceRows;
    const workspace = buildWorkspaceFromRows(rows);

    const identity = {
      canonicalIdentityKey: "workshop-rate-card",
      primaryItemKind: "create_task",
      topicKey: "task:rate-card",
      proposalRevision: 3,
      canonicalizedAt: now,
      userEditedFields: ["title"]
    };
    const [proposalRow, , legacyProposalRow] = rows.proposalBatches;
    const packet = reviewPacketFromRows(
      proposalRow,
      rows.pendingMutations.filter((row) => row.proposal_batch_id === proposalRow.id)
    );
    expect(packet).toMatchObject(identity);
    expect(workspace.proposalBatches?.[0]).toMatchObject(identity);
    const legacyIdentity = {
      canonicalIdentityKey: undefined,
      primaryItemKind: undefined,
      topicKey: undefined,
      proposalRevision: 1,
      canonicalizedAt: undefined,
      userEditedFields: []
    };
    expect(reviewPacketFromRows(legacyProposalRow, [])).toMatchObject(legacyIdentity);
    expect(workspace.proposalBatches?.[1]).toMatchObject(legacyIdentity);

    expect(workspace.proposalBatches?.[0]).toMatchObject({
      id: "batch-1",
      sourceType: "email",
      dedupeKey: "email:message-1:v1"
    });
    expect(workspace.proposalBatches?.map((batch) => batch.id)).toEqual(["batch-1", "batch-rejected"]);
    const duringAdmission = buildWorkspaceFromRows({
      ...rows,
      proposalBatches: [{ ...proposalRow, suggestion_admission_required: true }, ...rows.proposalBatches.slice(1)],
    });
    expect(duringAdmission.proposalBatches?.map(batch => batch.id)).toEqual(["batch-rejected"]);
    expect(duringAdmission.pendingMutations.some(mutation => mutation.proposalBatchId === proposalRow.id)).toBe(false);
    expect(workspace.pendingMutations[0]).toMatchObject({
      proposalBatchId: "batch-1",
      sequenceNo: 3,
      dedupeKey: "task:message-1:rate-card",
      reason: "Explicit reply action.",
      evidence: ["Please send your rate card by Friday."],
      confidence: 0.88,
      dependsOnMutationIds: ["mutation-contact"],
      selected: false
    });
    expect(workspace.contacts[0]).toMatchObject({
      entityType: "organization",
      primaryEmailNormalized: "aki@example.com",
      importance: "high",
      sourceRefs: [{ relation: "origin", emailMessageId: "message-1" }]
    });
    expect(workspace.opportunities[0]).toMatchObject({
      stage: "negotiating",
      valueAmount: 2500,
      nextAction: "Send revised rate card"
    });
    expect(workspace.tasks[0]).toMatchObject({
      priority: "high",
      owner: "manager",
      projectId: "plan-1",
      blockedReason: "Waiting on rate-card update."
    });
    expect(workspace.calendarItems[0]).toMatchObject({
      location: "Zoom",
      externalEventId: "calendar-event-1"
    });
    expect(workspace.plans[0]).toMatchObject({
      outcome: "Run the workshop and send follow-up assets.",
      progressPercent: 25,
      milestones: [{ title: "Finalize workshop terms", sortOrder: 1 }]
    });
  });

  it("turns workspace settings into a normalized row", () => {
    const settings = workspaceSettingsFromWorkspace(userId, {
      ...initialWorkspace,
      onboardingComplete: true,
      bootstrapStep: "personalization",
      identityNoteId: "identity-id",
      localePreference: "zh-CN",
      emailDraftingPreferences: {
        closingPhrase: "Best wishes",
        signatureName: "Yuchen",
        tone: "warm",
        fontFamily: "georgia",
        fontSizePx: 16
      }
    });

    expect(settings).toMatchObject({
      user_id: userId,
      onboarding_complete: true,
      bootstrap_step: "personalization",
      identity_note_id: "identity-id",
      locale_preference: "zh-CN",
      email_drafting_preferences: {
        closingPhrase: "Best wishes",
        signatureName: "Yuchen",
        tone: "warm",
        fontFamily: "georgia",
        fontSizePx: 16
      }
    });
  });

  it("reads email drafting preferences from workspace settings row", () => {
    const workspace = buildWorkspaceFromRows({
      settings: {
        ...baseSettings,
        email_drafting_preferences: {
          closingPhrase: "Best wishes",
          signatureName: "Yuchen",
          tone: "warm",
          fontFamily: "georgia",
          fontSizePx: 16
        }
      },
      connectors: [],
      noteFolders: [],
      notes: [],
      sourceRefs: [],
      noteSourceRefs: [],
      sessions: [],
      sessionItems: [],
      memoryCandidates: [],
      memoryFacts: [],
      pendingMutations: []
    });

    expect(workspace.emailDraftingPreferences).toMatchObject({
      closingPhrase: "Best wishes",
      signatureName: "Yuchen",
      tone: "warm",
      fontFamily: "georgia",
      fontSizePx: 16
    });
  });

  it("reads locale preference from workspace settings row", () => {
    const workspace = buildWorkspaceFromRows({
      settings: {
        ...baseSettings,
        locale_preference: "zh-CN"
      },
      connectors: [],
      noteFolders: [],
      notes: [],
      sourceRefs: [],
      noteSourceRefs: [],
      sessions: [],
      sessionItems: [],
      memoryCandidates: [],
      memoryFacts: [],
      pendingMutations: []
    });

    expect(workspace.localePreference).toBe("zh-CN");
  });

  it("ignores unsupported locale preference values", () => {
    const workspace = buildWorkspaceFromRows({
      settings: {
        ...baseSettings,
        locale_preference: "fr"
      },
      connectors: [],
      noteFolders: [],
      notes: [],
      sourceRefs: [],
      noteSourceRefs: [],
      sessions: [],
      sessionItems: [],
      memoryCandidates: [],
      memoryFacts: [],
      pendingMutations: []
    });

    expect(workspace.localePreference).toBeUndefined();
  });

  it("turns workspace object mutations into table writes", () => {
    const contact = applyWorkspaceMutationToRows(
      userId,
      {
        id: "mutation-contact",
        kind: "create_contact",
        contact: {
          label: "Aki Studio",
          kind: "client",
          email: "aki@example.com",
          organization: "Aki Studio",
          status: "lead",
          notes: "Interested in a June booking."
        }
      },
      now
    );
    const update = applyWorkspaceMutationToRows(
      userId,
      {
        id: "mutation-opportunity-update",
        kind: "update_opportunity",
        opportunityId: "opportunity-1",
        patch: {
          status: "won",
          valueLabel: "$2,500"
        }
      },
      now
    );

    expect(contact).toMatchObject({
      operation: "insert",
      table: "workspace_contacts",
      row: {
        user_id: userId,
        label: "Aki Studio",
        status: "lead",
        updated_at: now
      }
    });
    expect(update).toMatchObject({
      operation: "update",
      table: "workspace_opportunities",
      targetId: "opportunity-1",
      row: {
        status: "won",
        value_label: "$2,500",
        updated_at: now
      }
    });
    expect(update.row).not.toHaveProperty("title");
  });

  it("turns direct object updates into tenant-scoped row updates", () => {
    const contactUpdate = applyWorkspaceMutationToRows(
      userId,
      {
        id: "mutation-contact-update",
        kind: "update_contact",
        contactId: "contact-1",
        patch: {
          label: "Aki Studio Updated",
          status: "active",
          relationshipToUser: null,
          phone: null,
          location: null
        }
      },
      now
    );
    const taskCreate = applyWorkspaceMutationToRows(
      userId,
      {
        id: "mutation-task-create",
        kind: "create_task",
        task: {
          title: "Send workshop quote",
          status: "open",
          sourceType: "opportunity",
          sourceId: "opportunity-1"
        }
      },
      now
    );

    expect(contactUpdate).toMatchObject({
      operation: "update",
      table: "workspace_contacts",
      targetId: "contact-1",
      row: {
        label: "Aki Studio Updated",
        status: "active",
        relationship_to_user: null,
        phone: null,
        location: null,
        updated_at: now
      }
    });
    expect(taskCreate).toMatchObject({
      operation: "insert",
      table: "workspace_tasks",
      row: {
        user_id: userId,
        title: "Send workshop quote",
        source_type: "opportunity",
        source_id: "opportunity-1",
        updated_at: now
      }
    });
  });

  it("turns managed workspace foundation mutation fields into table writes", () => {
    const contact = applyWorkspaceMutationToRows(
      userId,
      {
        id: "mutation-contact-foundation",
        kind: "create_contact",
        contact: {
          label: "Aki Studio",
          kind: "partner",
          email: "Aki@Example.com",
          organization: "Aki Studio",
          relationshipToUser: "Workshop collaborator",
          phone: "+81 90 0000 0000",
          location: "Tokyo, Japan",
          status: "active",
          notes: "Important workshop partner.",
          entityType: "organization",
          importance: "high",
          relationshipSummary: "Commercial workshop partner.",
          nextFollowUpAt: "2026-05-27T00:00:00.000Z"
        }
      },
      now
    );
    const project = applyWorkspaceMutationToRows(
      userId,
      {
        id: "mutation-project-foundation",
        kind: "create_plan",
        plan: {
          title: "Kyoto workshop delivery",
          kind: "client_pipeline",
          status: "planned",
          goalIds: ["book_clients"],
          summary: "Deliver the confirmed workshop.",
          outcome: "Run the workshop and send follow-up assets.",
          targetAt: "2026-06-30T00:00:00.000Z",
          progressPercent: 10,
          riskSummary: "Usage terms pending.",
          blockerSummary: "Waiting for signed scope."
        }
      },
      now
    );
    const task = applyWorkspaceMutationToRows(
      userId,
      {
        id: "mutation-task-foundation",
        kind: "create_task",
        task: {
          title: "Send revised rate card",
          status: "waiting",
          priority: "high",
          owner: "manager",
          projectId: "project-1",
          opportunityId: "opportunity-1",
          contactId: "contact-1",
          sourceEmailMessageId: "message-1",
          blockedReason: "Waiting on rate-card update."
        }
      },
      now
    );

    expect(contact).toMatchObject({
      table: "workspace_contacts",
      row: {
        entity_type: "organization",
        primary_email_normalized: "aki@example.com",
        importance: "high",
        relationship_summary: "Commercial workshop partner.",
        relationship_to_user: "Workshop collaborator",
        phone: "+81 90 0000 0000",
        location: "Tokyo, Japan",
        next_follow_up_at: "2026-05-27T00:00:00.000Z"
      }
    });
    expect(project).toMatchObject({
      table: "workspace_plans",
      row: {
        status: "planned",
        outcome: "Run the workshop and send follow-up assets.",
        target_at: "2026-06-30T00:00:00.000Z",
        progress_percent: 10,
        risk_summary: "Usage terms pending.",
        blocker_summary: "Waiting for signed scope."
      }
    });
    expect(task).toMatchObject({
      table: "workspace_tasks",
      row: {
        status: "waiting",
        priority: "high",
        owner: "manager",
        project_id: "project-1",
        opportunity_id: "opportunity-1",
        contact_id: "contact-1",
        source_email_message_id: "message-1",
        blocked_reason: "Waiting on rate-card update."
      }
    });
  });

  it("normalizes legacy relational bootstrap steps into the current two-step flow", () => {
    const workspace = buildWorkspaceFromRows({
      settings: {
        user_id: userId,
        onboarding_complete: false,
        bootstrap_step: "folders",
        bootstrap_answers: null,
        identity_note_id: null,
        soul_note_id: null,
        agents_note_id: null,
        locale_preference: null
      },
      connectors: [],
      noteFolders: [],
      notes: [],
      sourceRefs: [],
      noteSourceRefs: [],
      sessions: [],
      sessionItems: [],
      memoryCandidates: [],
      memoryFacts: [],
      pendingMutations: [],
    });

    expect(workspace.bootstrapStep).toBe("personalization");
  });

  it("normalizes legacy persisted connect-email todos", () => {
    const workspace = buildWorkspaceFromRows({
      settings: {
        user_id: userId,
        onboarding_complete: true,
        bootstrap_step: "personalization",
        bootstrap_answers: null,
        identity_note_id: null,
        soul_note_id: null,
        agents_note_id: null,
        locale_preference: null,
        onboarding_todos: [
          {
            id: "todo-connect-email",
            label: "Old connect email label",
            description: "Old copy",
            done: true
          } as never
        ]
      },
      connectors: [],
      noteFolders: [],
      notes: [],
      sourceRefs: [],
      noteSourceRefs: [],
      sessions: [],
      sessionItems: [],
      memoryCandidates: [],
      memoryFacts: [],
      pendingMutations: [],
    });

    expect(workspace.onboardingTodos).toEqual([
      {
        ...DEFAULT_ONBOARDING_TODOS[0],
        done: false
      }
    ]);
  });

  it("derives creator profile data from legacy relational bootstrap answers", () => {
    const workspace = buildWorkspaceFromRows({
      settings: {
        user_id: userId,
        onboarding_complete: true,
        bootstrap_step: "personalization",
        bootstrap_answers: {
          influencerType: "Writer",
          platforms: "Newsletter, Website",
          contentTypes: "Essays",
          audience: "Independent builders",
          sponsorGoals: "Grow paid subscribers",
          brandCategories: "Readers and sponsors",
          dealPreferences: "No gambling sponsors",
          agentName: "Mina",
          agentNameCustom: "",
          voicePreset: "calm_operator",
          voiceInstructions: "",
          tone: "",
          workflowStyle: "",
          folderPreference: ""
        },
        identity_note_id: null,
        soul_note_id: null,
        agents_note_id: null,
        locale_preference: null
      },
      connectors: [],
      noteFolders: [],
      notes: [],
      sourceRefs: [],
      noteSourceRefs: [],
      sessions: [],
      sessionItems: [],
      memoryCandidates: [],
      memoryFacts: [],
      pendingMutations: [],
    });

    expect(workspace.bootstrapAnswers?.sponsorGoals).toBe("Grow paid subscribers");
    expect(workspace.bootstrapAnswers?.creatorProfile).toMatchObject({
      creatorType: "Writer",
      channels: ["Newsletter", "Website"],
      contentOrOffer: "Essays",
      audience: "Independent builders",
      goals: ["manage_partnerships"],
      importantRelationships: "Readers and sponsors",
      boundariesAndPreferences: "No gambling sponsors"
    });
  });

  it("normalizes legacy bootstrap answers when writing workspace settings rows", () => {
    const settings = workspaceSettingsFromWorkspace(userId, {
      ...initialWorkspace,
      bootstrapAnswers: {
        influencerType: "Educator",
        platforms: "YouTube",
        contentTypes: "Courses",
        audience: "Japanese learners",
        sponsorGoals: "Find course students",
        brandCategories: "Students and schools",
        dealPreferences: "No weekend calls",
        agentName: "Mina",
        agentNameCustom: "",
        voicePreset: "calm_operator",
        voiceInstructions: "",
        tone: "",
        workflowStyle: "",
        folderPreference: ""
      }
    });

    expect(settings.bootstrap_answers?.sponsorGoals).toBe("Find course students");
    expect(settings.bootstrap_answers?.creatorProfile).toMatchObject({
      creatorType: "Educator",
      channels: ["YouTube"],
      contentOrOffer: "Courses",
      audience: "Japanese learners",
      importantRelationships: "Students and schools",
      boundariesAndPreferences: "No weekend calls"
    });
  });

  it("applies approved mutations to relational row inserts", () => {
    const mutation: ProposedWorkspaceMutation = {
      id: "pending-1",
      kind: "create_folder",
      path: "New Sponsors",
      role: "Sponsor notes",
      routingGuidance: "Route sponsor context here."
    };

    expect(applyWorkspaceMutationToRows(userId, mutation, now)).toEqual({
      operation: "upsert",
      table: "note_folders",
      row: {
        user_id: userId,
        path: "New Sponsors",
        created_by: "agent",
        metadata: {
          approved_at: now,
          role: "Sponsor notes",
          routing_guidance: "Route sponsor context here."
        }
      }
    });
  });

  it("can map bootstrap note mutations as approved rows", () => {
    const mutation: ProposedWorkspaceMutation = {
      id: "bootstrap-identity",
      kind: "create_note",
      title: "identity.md",
      folderPath: "Profile",
      noteType: "identity",
      bodyMd: "# identity.md"
    };

    expect(applyWorkspaceMutationToRows(userId, mutation, now, { trustState: "approved" })).toMatchObject({
      table: "notes",
      row: {
        folder_path: "Profile",
        title: "identity.md",
        trust_state: "approved",
        frontmatter_json: {
          owner: "agent",
          trustState: "approved"
        },
        tags: ["identity"]
      }
    });
  });

  it("removes legacy demo workspace artifacts without removing user data", () => {
    const workspace = {
      ...initialWorkspace,
      noteFolders: [
        { id: "folder-partners", path: "My sponsor partners", createdBy: "user" as const },
        { id: "folder-real", path: "My sponsor partners", createdBy: "agent" as const },
        { id: "folder-real-2", path: "Real sponsors", createdBy: "user" as const }
      ],
      notes: [
        {
          id: "note-fenty-brand",
          folderPath: "My sponsor partners/Fenty Beauty",
          title: "Fenty Beauty",
          noteType: "brand" as const,
          bodyMd: "Demo",
          frontmatter: {},
          trustState: "approved" as const,
          tags: [],
          sourceRefs: [],
          updatedAt: now
        },
        {
          id: "note-real",
          folderPath: "My sponsor partners",
          title: "My real sponsor note",
          noteType: "brand" as const,
          bodyMd: "Real",
          frontmatter: {},
          trustState: "approved" as const,
          tags: [],
          sourceRefs: [],
          updatedAt: now
        }
      ],
      pendingMutations: [
        {
          id: "demo-pending",
          kind: "create_folder" as const,
          path: "My sponsor partners/Fenty Beauty/Campaigns",
          role: "Demo",
          routingGuidance: "Demo"
        },
        {
          id: "real-pending",
          kind: "create_folder" as const,
          path: "Real sponsors",
          role: "Real",
          routingGuidance: "Real"
        }
      ],
      chatMessages: [
        {
          id: "msg-demo",
          role: "assistant" as const,
          body: "Good morning. I found two sponsor conversations worth reviewing. Fenty needs a reply draft, and one older campaign needs a usage-rights follow-up."
        },
        { id: "msg-real", role: "assistant" as const, body: "Real message" }
      ]
    };

    const cleaned = removeLegacyDemoWorkspaceData(workspace);

    expect(cleaned.noteFolders.map((folder) => folder.id)).toEqual(["folder-real", "folder-real-2"]);
    expect(cleaned.notes.map((note) => note.id)).toEqual(["note-real"]);
    expect(cleaned.pendingMutations.map((mutation) => mutation.id)).toEqual(["real-pending"]);
    expect(cleaned.chatMessages.map((message) => message.id)).toEqual(["msg-real"]);
  });

  it("returns chat messages from settings.chat_messages JSONB (not a separate table)", () => {
    // Bug: the client PATCHes chatMessages to workspace_settings.chat_messages
    // JSONB, but the GET path queried a separate (non-existent) chat_messages
    // table, returning [] and wiping the chat log on the next refetch.
    const persistedMessage = {
      id: "msg-synthetic-1",
      role: "assistant" as const,
      body: "Mina here! Connect your email unlocks the inbox flow.",
      inlineAction: {
        kind: "connect_email" as const,
        label: "Set up email",
        provider: "gmail" as const
      },
      memoryEntryIds: ["memory-1"]
    };
    const workspace = buildWorkspaceFromRows({
      settings: {
        user_id: userId,
        onboarding_complete: true,
        bootstrap_step: "personalization",
        bootstrap_answers: { agentName: "Mina" },
        identity_note_id: null,
        soul_note_id: null,
        agents_note_id: null,
        locale_preference: null,
        chat_messages: [persistedMessage]
      },
      connectors: [],
      noteFolders: [],
      notes: [],
      sourceRefs: [],
      noteSourceRefs: [],
      sessions: [],
      sessionItems: [],
      memoryCandidates: [],
      memoryFacts: [],
      contacts: [],
      opportunities: [],
      tasks: [],
      calendarItems: [],
      plans: [],
      pendingMutations: [],
    });

    expect(workspace.chatMessages.map((message) => message.id)).toEqual(["msg-synthetic-1"]);
    expect(workspace.chatMessages[0]?.body).toBe(persistedMessage.body);
    expect(workspace.chatMessages[0]?.inlineAction).toEqual(persistedMessage.inlineAction);
    expect(workspace.chatMessages[0]?.memoryEntryIds).toEqual(["memory-1"]);
  });

  it("appends chat messages through the atomic RPC when available", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [], error: null });

    const message = await appendChatMessage(userId, "assistant", "Hello", { rpc, from: vi.fn() } as never, {
      inlineAction: {
        kind: "connect_email",
        label: "Set up email",
        provider: "gmail"
      },
      memoryEntryIds: ["memory-1"]
    });

    expect(message).toMatchObject({
      role: "assistant",
      body: "Hello",
      inlineAction: {
        kind: "connect_email",
        label: "Set up email",
        provider: "gmail"
      },
      memoryEntryIds: ["memory-1"]
    });
    expect(rpc).toHaveBeenCalledWith("om_append_workspace_chat_message", {
      p_user_id: userId,
      p_message: expect.objectContaining({
        id: message.id,
        role: "assistant",
        body: "Hello",
        inlineAction: {
          kind: "connect_email",
          label: "Set up email",
          provider: "gmail"
        },
        memoryEntryIds: ["memory-1"]
      })
    });
  });

  it("claims and finalizes retry-safe chat turns through RPCs", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ turn_id: "turn-1", status: "claimed", response_json: null, claimed: true }], error: null })
      .mockResolvedValueOnce({ data: { id: "turn-1" }, error: null });
    const db = { rpc, from: vi.fn() } as never;

    await expect(claimAgentChatTurn(userId, "client-turn-1", "Hello", db)).resolves.toEqual({
      turnId: "turn-1",
      status: "claimed",
      responseJson: null,
      claimed: true
    });
    await finalizeAgentChatTurn(userId, "turn-1", "succeeded", { reply: "Hi" }, undefined, db);

    expect(rpc).toHaveBeenNthCalledWith(1, "om_claim_agent_chat_turn", {
      p_user_id: userId,
      p_client_turn_id: "client-turn-1",
      p_user_message: "Hello"
    });
    expect(rpc).toHaveBeenNthCalledWith(2, "om_finalize_agent_chat_turn", {
      p_user_id: userId,
      p_turn_id: "turn-1",
      p_status: "succeeded",
      p_response_json: { reply: "Hi" },
      p_error_message: null
    });
  });
});

it("groups relationship affiliations with linear work while preserving each person's order", () => {
  const rows: WorkspaceRows = { ...createInitialWorkspaceRows(userId), pendingMutations: [] };
  rows.contacts = Array.from({ length: 200 }, (_, index) => ({
    id: `person-${index}`, label: `Person ${index}`, kind: "client", status: "active", notes: "", updated_at: now,
  }));
  let personReads = 0;
  rows.affiliations = Array.from({ length: 100 }, (_, index) => ({
    id: `affiliation-${index}`, get person_id() { personReads++; return `person-${index % 20}`; },
    organization_id: "organization", status: "current", updated_at: now,
  }));
  const workspace = buildWorkspaceFromRows(rows);
  expect(workspace.contacts[0].affiliations?.map(item => item.id)).toEqual([
    "affiliation-0", "affiliation-20", "affiliation-40", "affiliation-60", "affiliation-80",
  ]);
  expect(workspace.contacts[199].affiliations).toEqual([]);
  expect(personReads).toBeLessThanOrEqual(300);
});
