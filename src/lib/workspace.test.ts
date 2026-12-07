import { describe, expect, it } from "vitest";
import {
  loadStoredWorkspaceIfPresent,
  loadStoredWorkspace,
  normalizeBootstrapAnswers,
  saveStoredWorkspace,
  workspaceStorageKey
} from "./workspace";
import { applyMutation, queueMutations, removePendingMutation } from "./workspace-mutations";
import { initialWorkspace } from "./sample-workspace";

describe("workspace mutation approvals", () => {
  it("treats missing or malformed stored workspaces as unavailable", () => {
    window.localStorage.clear();

    expect(loadStoredWorkspaceIfPresent(initialWorkspace)).toBeNull();

    window.localStorage.setItem(workspaceStorageKey, "{");

    expect(loadStoredWorkspaceIfPresent(initialWorkspace)).toBeNull();
  });

  it("stores workspaces under user-scoped keys", () => {
    window.localStorage.clear();
    saveStoredWorkspace(initialWorkspace, "user-a");
    saveStoredWorkspace({ ...initialWorkspace, settingsOpen: true }, "user-b");

    expect(window.localStorage.getItem(workspaceStorageKey)).toBeNull();
    expect(loadStoredWorkspace(initialWorkspace, "user-a").settingsOpen).toBe(false);
    expect(loadStoredWorkspace(initialWorkspace, "user-b").settingsOpen).toBe(true);
  });

  it("normalizes legacy bootstrap steps to the current two-step flow", () => {
    window.localStorage.clear();
    window.localStorage.setItem(
      workspaceStorageKey,
      JSON.stringify({
        ...initialWorkspace,
        bootstrapStep: "content"
      })
    );

    expect(loadStoredWorkspace(initialWorkspace).bootstrapStep).toBe("creator");
  });

  it("derives a creator profile from legacy sponsor-coded bootstrap answers", () => {
    const normalized = normalizeBootstrapAnswers({
      influencerType: "Beauty creator",
      platforms: "Instagram, TikTok",
      contentTypes: "Tutorials",
      audience: "Skincare beginners",
      sponsorGoals: "Better sponsor replies",
      brandCategories: "Beauty",
      dealPreferences: "Clarify usage rights",
      tone: "Warm",
      workflowStyle: "Daily briefing",
      folderPreference: "Simple folders",
      agentName: "Mina",
      agentNameCustom: "",
      voicePreset: "warm_friend",
      voiceInstructions: "Be concise."
    });

    expect(normalized.sponsorGoals).toBe("Better sponsor replies");
    expect(normalized.creatorProfile).toEqual({
      creatorType: "Beauty creator",
      channels: ["Instagram", "TikTok"],
      contentOrOffer: "Tutorials",
      audience: "Skincare beginners",
      goals: ["manage_partnerships"],
      customGoal: "Better sponsor replies",
      revenueModels: ["partnerships"],
      importantRelationships: "Beauty",
      boundariesAndPreferences: "Clarify usage rights"
    });
  });

  it("keeps existing creator profiles unchanged during normalization", () => {
    const answers = {
      creatorProfile: {
        creatorType: "Photographer",
        channels: ["Website"],
        contentOrOffer: "Client shoots",
        audience: "Local families",
        goals: ["book_clients" as const],
        revenueModels: ["client_services" as const],
        importantRelationships: "Clients",
        boundariesAndPreferences: "No unpaid shoots"
      },
      agentName: "Mina",
      agentNameCustom: "",
      voicePreset: "calm_operator" as const,
      voiceInstructions: "",
      tone: "",
      workflowStyle: "",
      folderPreference: ""
    };

    expect(normalizeBootstrapAnswers(answers)).toBe(answers);
  });

  it("queues proposed mutations without applying them", () => {
    const workspace = queueMutations(initialWorkspace, [
      {
        id: "folder-approval",
        kind: "create_folder",
        path: "Sponsors",
        role: "Sponsor relationships",
        routingGuidance: "Store sponsor notes here."
      }
    ]);

    expect(workspace.pendingMutations).toHaveLength(1);
    expect(workspace.noteFolders.some((folder) => folder.path === "Sponsors")).toBe(false);
  });

  it("applies approved folder mutations", () => {
    const mutation = {
      id: "folder-approval",
      kind: "create_folder" as const,
      path: "Sponsors",
      role: "Sponsor relationships",
      routingGuidance: "Store sponsor notes here."
    };
    const queued = queueMutations(initialWorkspace, [mutation]);
    const approved = applyMutation(queued, mutation);

    expect(approved.pendingMutations).toHaveLength(0);
    expect(approved.noteFolders.some((folder) => folder.path === "Sponsors")).toBe(true);
  });

  it("sets AGENTS.md as the active behavior note when approved", () => {
    const mutation = {
      id: "agents-approval",
      kind: "create_note" as const,
      title: "AGENTS.md",
      folderPath: "OpenClaw",
      noteType: "skill" as const,
      bodyMd: "# AGENTS.md"
    };
    const queued = queueMutations(initialWorkspace, [mutation]);
    const approved = applyMutation(queued, mutation);

    expect(approved.agentsNoteId).toBe(approved.notes[0].id);
    expect(approved.agentSkillNoteId).toBe(approved.notes[0].id);
  });

  it("does not treat TOOLS.md as the active behavior note", () => {
    const agentsMutation = {
      id: "agents-approval",
      kind: "create_note" as const,
      title: "AGENTS.md",
      folderPath: "OpenClaw",
      noteType: "skill" as const,
      bodyMd: "# AGENTS.md"
    };
    const toolsMutation = {
      id: "tools-approval",
      kind: "create_note" as const,
      title: "TOOLS.md",
      folderPath: "OpenClaw",
      noteType: "skill" as const,
      bodyMd: "# TOOLS.md"
    };
    const withAgents = applyMutation(queueMutations(initialWorkspace, [agentsMutation]), agentsMutation);
    const withTools = applyMutation(queueMutations(withAgents, [toolsMutation]), toolsMutation);

    expect(withTools.agentsNoteId).toBe(withAgents.agentsNoteId);
  });

  it("does not set legacy root notes as active canonical prompt notes when approved", () => {
    const mutations = [
      {
        id: "identity-approval",
        kind: "create_note" as const,
        title: "IDENTITY.md",
        folderPath: "OpenClaw",
        noteType: "identity" as const,
        bodyMd: "# IDENTITY.md"
      },
      {
        id: "soul-approval",
        kind: "create_note" as const,
        title: "SOUL.md",
        folderPath: "OpenClaw",
        noteType: "soul" as const,
        bodyMd: "# SOUL.md"
      }
    ];
    const queued = queueMutations(initialWorkspace, mutations);
    const withIdentity = applyMutation(queued, mutations[0]);
    const approved = applyMutation(withIdentity, mutations[1]);

    expect(approved.identityNoteId).toBeUndefined();
    expect(approved.soulNoteId).toBeUndefined();
  });

  it("applies approved workspace object mutations", () => {
    const contactMutation = {
      id: "contact-approval",
      kind: "create_contact" as const,
      contact: {
        label: "Aki Studio",
        kind: "client" as const,
        email: "aki@example.com",
        organization: "Aki Studio",
        status: "lead" as const,
        notes: "Interested in a June booking."
      }
    };
    const opportunityMutation = {
      id: "opportunity-approval",
      kind: "create_opportunity" as const,
      opportunity: {
        title: "June booking",
        kind: "booking" as const,
        status: "open" as const,
        valueLabel: "$2,000",
        notes: "Prepare a quote."
      }
    };
    const queued = queueMutations(initialWorkspace, [contactMutation, opportunityMutation]);
    const withContact = applyMutation(queued, contactMutation);
    const approved = applyMutation(withContact, opportunityMutation);

    expect(approved.pendingMutations).toHaveLength(0);
    expect(approved.contacts[0]).toMatchObject({ label: "Aki Studio", status: "lead" });
    expect(approved.opportunities[0]).toMatchObject({ title: "June booking", valueLabel: "$2,000" });
  });

  it("rejects pending mutations without changing folders", () => {
    const queued = queueMutations(initialWorkspace, [
      {
        id: "folder-reject",
        kind: "create_folder",
        path: "Rejected",
        role: "Should not exist",
        routingGuidance: "Should not exist"
      }
    ]);
    const rejected = removePendingMutation(queued, "folder-reject");

    expect(rejected.pendingMutations).toHaveLength(0);
    expect(rejected.noteFolders.some((folder) => folder.path === "Rejected")).toBe(false);
  });
});
