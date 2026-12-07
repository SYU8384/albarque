import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  authState: { user: { id: "u1", email: "u@x" } as { id: string; email: string } | null },
  getWorkspace: vi.fn()
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!mocks.authState.user) {
      const error = new Error("Authentication required.");
      error.name = "AuthRequiredError";
      throw error;
    }
    return mocks.authState.user;
  },
  authApiErrorResponse: (error: unknown) => {
    if (error instanceof Error && error.message === "Authentication required.") {
      return { status: 401, body: { error: error.message } };
    }
    return undefined;
  }
}));

vi.mock("@/lib/server/workspace-store", () => ({
  getWorkspaceForUser: mocks.getWorkspace
}));

import { GET } from "./route";

beforeEach(() => {
  mocks.authState.user = { id: "u1", email: "u@x" };
  mocks.getWorkspace.mockReset().mockResolvedValue(makeWorkspace());
});

describe("GET /api/workspace/export", () => {
  it("returns a zip containing approved/canonical markdown and redacted workspace JSON", async () => {
    const response = await GET(new NextRequest("http://localhost"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toContain("albarque-workspace-");

    const zipText = Buffer.from(await response.arrayBuffer()).toString("utf8");
    expect(zipText).toContain("notes/System/AGENTS.md");
    expect(zipText).toContain("notes/Approved/Sponsor Deal.md");
    expect(zipText).not.toContain("notes/Working/Scratch.md");
    expect(zipText).toContain("workspace-redacted.json");
    expect(zipText).toContain("\"verificationToken\": \"redacted\"");
    expect(zipText).not.toContain("forwarding-secret-token");
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.authState.user = null;
    const response = await GET(new NextRequest("http://localhost"));
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Authentication required." });
    expect(mocks.getWorkspace).not.toHaveBeenCalled();
  });
});

function makeWorkspace(): Workspace {
  return {
    onboardingComplete: true,
    memoryAutoMode: "safe",
    settingsOpen: false,
    onboardingTodos: [],
    pendingMutations: [],
    connectors: [
      {
        id: "c1",
        kind: "gmail",
        label: "Gmail",
        description: "Gmail connector",
        status: "connected",
        enabledPermissions: ["email_polling"],
        availablePermissions: ["email_polling", "draft_replies"]
      }
    ],
    emailRoute: {
      agentEmail: "agent@example.com",
      routeKey: "route-key",
      forwardingVerified: true,
      verificationToken: "forwarding-secret-token"
    },
    emailDrafts: [],
    emailMessages: [],
    noteFolders: [],
    sessions: [],
    notes: [
      {
        id: "n1",
        folderPath: "System",
        title: "AGENTS.md",
        noteType: "identity",
        bodyMd: "Canonical system note",
        frontmatter: {},
        trustState: "working",
        tags: [],
        sourceRefs: [],
        updatedAt: "2026-06-12T00:00:00Z"
      },
      {
        id: "n2",
        folderPath: "Approved",
        title: "Sponsor Deal",
        noteType: "sponsor",
        bodyMd: "Approved sponsor note",
        frontmatter: {},
        trustState: "approved",
        tags: [],
        sourceRefs: [],
        updatedAt: "2026-06-12T00:00:00Z"
      },
      {
        id: "n3",
        folderPath: "Working",
        title: "Scratch",
        noteType: "memory",
        bodyMd: "Working note only",
        frontmatter: {},
        trustState: "working",
        tags: [],
        sourceRefs: [],
        updatedAt: "2026-06-12T00:00:00Z"
      }
    ],
    memoryCandidates: [],
    memoryFacts: [],
    canonicalMemoryEntries: [],
    contacts: [],
    opportunities: [],
    tasks: [],
    calendarItems: [],
    plans: [],
    chatMessages: []
  };
}
