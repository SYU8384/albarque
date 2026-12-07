import { describe, expect, it } from "vitest";
import {
  buildSystemPrompt,
  buildMiniMaxMessages,
  fallbackBootstrapMutations,
  getPinnedContextNotes,
  mutationsFromToolCalls,
  parseAgentResponse
} from "./minimax-agent";
import { initialWorkspace } from "./sample-workspace";
import type { Workspace } from "./types";

describe("MiniMax agent helpers", () => {
  it("builds messages with agent skill and workspace context", () => {
    const messages = buildMiniMaxMessages({
      mode: "chat",
      userMessage: "What should I do today?",
      workspaceSnapshot: initialWorkspace
    });

    expect(messages[0].role).toBe("system");
    expect(messages[0].content).toContain("Albarque");
    expect(messages[1].content).toContain("What should I do today?");
  });

  it("loads OpenClaw canonical files into the system prompt and keeps INDEX.md out of normal chat context", () => {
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

    const messages = buildMiniMaxMessages({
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

  it("still supports lowercase AGENTS.md canonical files", () => {
    const messages = buildMiniMaxMessages({
      mode: "chat",
      userMessage: "What should I do today?",
      workspaceSnapshot: {
        ...initialWorkspace,
        notes: [
          {
            id: "note-agents",
            title: "agents.md",
            noteType: "skill" as const,
            folderPath: "Profile",
            bodyMd: "# agents.md\nLegacy AGENTS",
            frontmatter: {},
            trustState: "approved" as const,
            tags: [],
            sourceRefs: [],
            updatedAt: "2026-05-24T00:00:00.000Z"
          }
        ]
      }
    });

    expect(messages[0].content).toContain("Legacy AGENTS");
  });

  it("uses a built-in AGENTS.md default for old workspaces", () => {
    const messages = buildMiniMaxMessages({
      mode: "chat",
      userMessage: "What should I do today?",
      workspaceSnapshot: {
        ...initialWorkspace,
        notes: []
      }
    });

    expect(messages[0].content).toContain("Approved AGENTS.md:");
    expect(messages[0].content).toContain("private creator/business manager");
    expect(messages[0].content).toContain("No durable memory has been promoted yet.");
  });

  it("includes index.md and folders when the user asks to write or route notes", () => {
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

    const messages = buildMiniMaxMessages({
      mode: "chat",
      userMessage: "Write this memory into the right note folder.",
      workspaceSnapshot: workspace
    });
    const payload = JSON.parse(messages[1].content);

    expect(messages[0].content).toContain("Folder routing context from index.md");
    expect(payload.folders).toHaveLength(1);
    expect(payload.notes.slice(0, 2).map((note: { title: string }) => note.title)).toEqual(["index.md"]);
  });

  it("includes index.md for bootstrap and setup generation modes", () => {
    const workspace = {
      ...initialWorkspace,
      notes: [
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

    const messages = buildMiniMaxMessages({
      mode: "bootstrap_profile",
      userMessage: "Create my setup.",
      workspaceSnapshot: workspace
    });
    const payload = JSON.parse(messages[1].content);

    expect(buildSystemPrompt(workspace, true)).toContain("No approved folders exist yet.");
    expect(payload.notes.map((note: { title: string }) => note.title)).toContain("index.md");
  });

  it("parses JSON agent responses into approval-first mutations", () => {
    const response = parseAgentResponse(
      JSON.stringify({
        reply: "I drafted a note for approval.",
        citations: [],
        proposedMutations: [
          {
            id: "m1",
            kind: "create_folder",
            path: "Sponsors",
            role: "Sponsor relationships",
            routingGuidance: "Store sponsor facts here."
          }
        ]
      })
    );

    expect(response.reply).toBe("I drafted a note for approval.");
    expect(response.proposedMutations).toHaveLength(1);
  });

  it("parses email draft payloads for inbound email processing", () => {
    const response = parseAgentResponse(
      JSON.stringify({
        reply: "Drafted for approval.",
        citations: [],
        proposedMutations: [],
        emailDraft: {
          summary: "Brand asked about June sponsorship.",
          suggestedReply: "Thanks for reaching out. Can you share budget and usage rights?",
          actionItems: ["Ask about budget", "Ask about usage rights"]
        }
      })
    );

    expect(response.emailDraft).toEqual({
      summary: "Brand asked about June sponsorship.",
      suggestedReply: "Thanks for reaching out. Can you share budget and usage rights?",
      actionItems: ["Ask about budget", "Ask about usage rights"]
    });
  });

  it("converts MiniMax-compatible tool calls into proposed mutations", () => {
    const mutations = mutationsFromToolCalls([
      {
        function: {
          name: "propose_note_write",
          arguments: JSON.stringify({
            title: "user.md",
            folderPath: "Profile",
            noteType: "user",
            bodyMd: "# user.md"
          })
        }
      }
    ]);

    expect(mutations).toEqual([
      {
        id: expect.stringContaining("tool-"),
        kind: "create_note",
        title: "user.md",
        folderPath: "Profile",
        noteType: "user",
        bodyMd: "# user.md"
      }
    ]);
  });

  it("converts workspace object tool calls into approval-first mutations", () => {
    const mutations = mutationsFromToolCalls([
      {
        function: {
          name: "propose_workspace_object",
          arguments: JSON.stringify({
            action: "create_opportunity",
            payload: {
              title: "June sponsor slot",
              kind: "sponsor_deal",
              status: "open",
              valueLabel: "$5,000",
              notes: "Ask about usage rights."
            }
          })
        }
      }
    ]);

    expect(mutations).toEqual([
      {
        id: expect.stringContaining("tool-"),
        kind: "create_opportunity",
        opportunity: {
          title: "June sponsor slot",
          kind: "sponsor_deal",
          status: "open",
          valueLabel: "$5,000",
          notes: "Ask about usage rights."
        }
      }
    ]);
  });

  it("can generate deterministic bootstrap proposals for tests and recovery", () => {
    const workspace = {
      ...initialWorkspace,
      bootstrapAnswers: {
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
        voicePreset: "warm_friend" as const,
        voiceInstructions: "Be concise."
      }
    };

    const mutations = fallbackBootstrapMutations(workspace);
    const titles = mutations.map((mutation) => (mutation.kind === "create_note" ? mutation.title : mutation.kind));

    expect(mutations).toHaveLength(1);
    expect(titles).toEqual(["AGENTS.md"]);
    expect(mutations.some((mutation) => mutation.kind === "create_note" && mutation.title === "AGENTS.md")).toBe(true);
    expect(mutations.some((mutation) => mutation.kind === "create_note" && mutation.title === "TOOLS.md")).toBe(false);
    expect(mutations.some((mutation) => mutation.kind === "create_note" && mutation.title === "HEARTBEAT.md")).toBe(false);
    expect(mutations.some((mutation) => mutation.kind === "create_note" && mutation.title === "MEMORY.md")).toBe(false);
    expect(mutations.some((mutation) => mutation.kind === "create_note" && mutation.title === "index.md")).toBe(false);
    expect(
      mutations.some((mutation) => mutation.kind === "create_note" && mutation.bodyMd.includes("Write sponsor and deal facts to Sponsors."))
    ).toBe(false);
    expect(
      mutations.some(
        (mutation) =>
          mutation.kind === "create_note" &&
          mutation.bodyMd.includes("Use friendly, conversational language.") &&
          mutation.bodyMd.includes("personal assistant for work and everyday life")
      )
    ).toBe(true);
    expect(
      mutations.some(
        (mutation) =>
          mutation.kind === "create_note" &&
          mutation.bodyMd.includes("Be concise.")
      )
    ).toBe(true);
    expect(
      mutations.some((mutation) => mutation.kind === "create_note" && mutation.title === "AGENTS.md" && mutation.bodyMd.includes("- Goals: Manage partnerships, Custom: Better sponsor replies"))
    ).toBe(true);
    expect(
      mutations.some((mutation) => mutation.kind === "create_note" && mutation.title === "AGENTS.md" && mutation.bodyMd.includes("Agent voice preset"))
    ).toBe(false);
    expect(
      mutations.some((mutation) => mutation.kind === "create_note" && mutation.title === "AGENTS.md" && mutation.bodyMd.includes("Acknowledge relevant context and phrase next steps as approachable suggestions. Avoid forced enthusiasm."))
    ).toBe(true);
    expect(
      mutations.some((mutation) => mutation.kind === "create_note" && mutation.title === "AGENTS.md" && mutation.bodyMd.includes("Help the user organize work and everyday commitments, understand changes, and decide what to do next."))
    ).toBe(true);
    expect(
      mutations.some((mutation) => mutation.kind === "create_note" && mutation.title === "AGENTS.md" && mutation.bodyMd.includes("- Name: Mina"))
    ).toBe(true);
    expect(
      mutations.some((mutation) => mutation.kind === "create_note" && mutation.title === "AGENTS.md" && mutation.bodyMd.includes("Routines"))
    ).toBe(false);
    expect(
      mutations.some((mutation) => mutation.kind === "create_note" && mutation.title === "AGENTS.md" && mutation.bodyMd.includes("business rules, preferences, and creator/business context"))
    ).toBe(true);
  });

  it("adds goal-aware operating guidance without creating bootstrap folders", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      bootstrapAnswers: {
        creatorProfile: {
          creatorType: "Workshop educator",
          channels: ["Newsletter", "Website"],
          contentOrOffer: "Paid workshops",
          audience: "Independent designers",
          goals: ["book_clients", "sell_courses", "custom"],
          customGoal: "Coordinate grant-funded workshop leads",
          revenueModels: ["client_services", "courses"],
          importantRelationships: "Clients, students, grant partners",
          boundariesAndPreferences: "No unpaid strategy calls"
        },
        tone: "Calm",
        workflowStyle: "Daily briefing",
        folderPreference: "Simple folders",
        agentName: "Mina",
        agentNameCustom: "",
        voicePreset: "calm_operator" as const,
        voiceInstructions: ""
      }
    };

    const mutations = fallbackBootstrapMutations(workspace);
    const agentsMd = mutations.find((mutation) => mutation.kind === "create_note" && mutation.title === "AGENTS.md");

    expect(mutations).toHaveLength(1);
    expect(agentsMd?.bodyMd).toContain("Book clients, Sell courses, Custom: Coordinate grant-funded workshop leads");
    expect(agentsMd?.bodyMd).toContain("## Operating focus");
    expect(agentsMd?.bodyMd).toContain("Track inquiries, rates, client preferences, booking deadlines, and follow-up status.");
    expect(agentsMd?.bodyMd).toContain("Prioritize memory review, notes, preferences, rules, and relationship context hygiene.");
    expect(agentsMd?.bodyMd).toContain("Treat the custom goal as an explicit manager objective: Coordinate grant-funded workshop leads.");
    expect(mutations.find((mutation) => mutation.kind === "create_note" && mutation.title === "HEARTBEAT.md")).toBeUndefined();
  });
});
