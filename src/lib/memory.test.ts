import { describe, expect, it } from "vitest";
import {
  approveMemoryCandidate,
  draftAnswer,
  getCustomNoteFolders,
  getVaultFolders,
  pendingCandidates,
  rejectMemoryCandidate,
  retrieveContext
} from "./memory";
import { initialWorkspace } from "./sample-workspace";
import type { Workspace } from "./types";

const now = "2026-05-24T00:00:00.000Z";
const demoWorkspace: Workspace = {
  ...initialWorkspace,
  noteFolders: [
    {
      id: "folder-partners",
      path: "My sponsor partners",
      createdBy: "user"
    },
    {
      id: "folder-playbook",
      path: "My deal playbook",
      createdBy: "user"
    }
  ],
  notes: [
    {
      id: "note-fenty-brand",
      folderPath: "My sponsor partners/Fenty Beauty",
      title: "Fenty Beauty",
      noteType: "brand",
      bodyMd:
        "## Brand profile\nFenty Beauty asked about a sponsored TikTok and Instagram Reel bundle.\n\n## Deal history\nLast discussion: usage rights were not clarified.\n\n## Next action\nAsk for campaign dates, content count, exclusivity, usage rights, and budget range.",
      frontmatter: {
        owner: "agent",
        channel: "gmail",
        trustState: "approved"
      },
      trustState: "approved",
      tags: ["beauty", "sponsor", "rate-needed"],
      sourceRefs: [
        {
          id: "gmail-fenty-1",
          sourceType: "gmail",
          label: "Gmail: Fenty Beauty inquiry",
          excerpt: "We would love to discuss a paid TikTok and Reel package for June.",
          capturedAt: now
        }
      ],
      updatedAt: now
    },
    {
      id: "note-rate-floor",
      folderPath: "My deal playbook/Rate rules",
      title: "Minimum Sponsorship Rules",
      noteType: "rate",
      bodyMd:
        "## Rate floor\nDo not quote below $2,500 for a bundled TikTok and Instagram Reel unless there is a long-term campaign.\n\n## Required questions\nAlways ask about timeline, revisions, exclusivity, usage rights, and payment schedule.",
      frontmatter: {
        owner: "user",
        trustState: "approved"
      },
      trustState: "approved",
      tags: ["rules", "rates", "approved"],
      sourceRefs: [],
      updatedAt: now
    },
    {
      id: "note-daily-inbox",
      folderPath: "My deal playbook/Daily briefings",
      title: "Sponsor Inbox Briefing",
      noteType: "inbox",
      bodyMd: "## Today\nTwo sponsor emails need reply drafts.",
      frontmatter: {
        owner: "agent",
        trustState: "working"
      },
      trustState: "working",
      tags: ["briefing", "inbox"],
      sourceRefs: [],
      updatedAt: now
    }
  ],
  memoryCandidates: [
    {
      id: "candidate-usage-rights",
      title: "Usage Rights Rule",
      body:
        "## Rule\nBefore agreeing to a sponsor package, ask whether the brand wants organic usage, paid usage, whitelisting, or perpetual rights.",
      suggestedFolder: "Rules/Sponsorship Terms",
      state: "pending",
      sourceRefs: [
        {
          id: "gmail-fenty-1",
          sourceType: "gmail",
          label: "Gmail: Fenty Beauty inquiry",
          excerpt: "Can we discuss usage rights for paid media amplification?",
          capturedAt: now
        }
      ]
    }
  ],
  memoryFacts: [
    {
      id: "fact-rate-floor",
      text: "Minimum bundled TikTok + Instagram Reel sponsorship is $2,500.",
      noteId: "note-rate-floor",
      sourceRefIds: ["chat-rate-1"],
      approvedAt: now
    }
  ]
};

describe("manager memory system", () => {
  it("retrieves relevant approved notes and source refs for a sponsor question", () => {
    const context = retrieveContext(demoWorkspace, "What should I ask Fenty about usage rights?");

    expect(context.notes.map((note) => note.title)).toContain("Fenty Beauty");
    expect(context.sourceRefs.map((source) => source.label)).toContain("Gmail: Fenty Beauty inquiry");
  });

  it("keeps rejected notes out of retrieved context", () => {
    const workspace = {
      ...initialWorkspace,
      notes: demoWorkspace.notes.map((note) =>
        note.id === "note-fenty-brand" ? { ...note, trustState: "rejected" as const } : note
      )
    };

    const context = retrieveContext(workspace, "Fenty Beauty campaign");

    expect(context.notes.some((note) => note.id === "note-fenty-brand")).toBe(false);
  });

  it("keeps working notes out of trusted retrieval until approved", () => {
    const context = retrieveContext(demoWorkspace, "Sponsor Inbox Briefing");

    expect(context.notes.some((note) => note.id === "note-daily-inbox")).toBe(false);
  });

  it("promotes approved memory candidates into trusted notes and facts", () => {
    const updated = approveMemoryCandidate(demoWorkspace, "candidate-usage-rights");

    expect(pendingCandidates(updated.memoryCandidates)).toHaveLength(0);
    expect(updated.notes[0]).toMatchObject({
      title: "Usage Rights Rule",
      folderPath: "Rules/Sponsorship Terms",
      trustState: "approved"
    });
    expect(updated.memoryFacts[0].noteId).toBe(updated.notes[0].id);
  });

  it("marks rejected candidates without creating durable memory", () => {
    const updated = rejectMemoryCandidate(demoWorkspace, "candidate-usage-rights");

    expect(updated.memoryCandidates[0].state).toBe("rejected");
    expect(updated.notes.some((note) => note.title === "Usage Rights Rule")).toBe(false);
  });

  it("creates answer drafts with citations from retrieved context", () => {
    const context = retrieveContext(demoWorkspace, "Fenty rate reply");
    const answer = draftAnswer("Fenty rate reply", context);

    expect(answer.body).toContain("Based on");
    expect(answer.citations.length).toBeGreaterThan(0);
  });

  it("builds an Obsidian-like folder tree from note paths", () => {
    expect(getVaultFolders(demoWorkspace.notes)).toEqual([
      "My deal playbook",
      "My deal playbook/Daily briefings",
      "My deal playbook/Rate rules",
      "My sponsor partners",
      "My sponsor partners/Fenty Beauty"
    ]);
  });

  it("uses user-created note folders instead of pre-created creator folders", () => {
    expect(getCustomNoteFolders(demoWorkspace)).toEqual(["My deal playbook", "My sponsor partners"]);
  });
});
