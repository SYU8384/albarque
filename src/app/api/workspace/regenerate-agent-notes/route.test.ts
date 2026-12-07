import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  authState: { user: { id: "u1", email: "u@example.com" } as { id: string; email: string } | null },
  applyWorkspaceMutationsDirectly: vi.fn(),
  buildRegenerationBackupPath: vi.fn(() => `OpenClaw/_backup_${"2026-06-21T12-00-00-000Z"}`),
  createBackupNote: vi.fn(),
  fallbackBootstrapMutations: vi.fn(),
  getWorkspaceForUser: vi.fn(),
  listCanonicalNotesForUser: vi.fn(),
  resolveBootstrapLocale: vi.fn()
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
  getWorkspaceForUser: mocks.getWorkspaceForUser
}));

vi.mock("@/lib/agent-policy", () => ({
  fallbackBootstrapMutations: mocks.fallbackBootstrapMutations
}));

vi.mock("@/lib/server/workspace-mutation-store", () => ({
  applyWorkspaceMutationsDirectly: mocks.applyWorkspaceMutationsDirectly
}));

vi.mock("@/lib/server/regenerate-agent-notes", () => ({
  listCanonicalNotesForUser: mocks.listCanonicalNotesForUser,
  createBackupNote: mocks.createBackupNote,
  buildRegenerationBackupPath: mocks.buildRegenerationBackupPath
}));

vi.mock("@/lib/server/locale-resolution", () => ({
  resolveBootstrapLocale: (...args: unknown[]) => mocks.resolveBootstrapLocale(...args)
}));

vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    from: (table: string) => {
      if (table === "notes") {
        return {
          select: () => ({ eq: () => ({ order: () => ({ limit: () => ({ maybeSingle: () => Promise.resolve({ data: null }) }) }) }) }),
          insert: (row: unknown) => ({ select: () => ({ single: () => Promise.resolve({ data: { id: "inserted-id" } }) }) }),
          update: () => ({ eq: () => Promise.resolve({ error: null }) })
        };
      }
      if (table === "note_folders") {
        return {
          upsert: (row: unknown, opts: unknown) => ({ select: () => ({ single: () => Promise.resolve({ data: { id: "folder-id" } }) }) })
        };
      }
      return { select: () => ({ eq: () => Promise.resolve({ data: [] }) }) };
    }
  })
}));

import { POST } from "./route";

const baseWorkspace = {
  id: "workspace-1",
  bootstrapAnswers: {
    agentName: "Mina",
    voicePreset: "warm_friend",
    tone: "warm",
    workflowStyle: "async",
    folderPreference: "OpenClaw"
  }
};

beforeEach(() => {
  mocks.authState.user = { id: "u1", email: "u@example.com" };
  mocks.applyWorkspaceMutationsDirectly.mockReset().mockResolvedValue({ undoToken: undefined });
  mocks.createBackupNote.mockReset().mockResolvedValue("backup-note-id");
  mocks.fallbackBootstrapMutations.mockReset().mockReturnValue([
    { id: "m-agents", kind: "create_note", title: "AGENTS.md", folderPath: "OpenClaw", noteType: "skill", bodyMd: "Chinese AGENTS body" }
  ]);
  mocks.getWorkspaceForUser.mockReset().mockResolvedValue({
    ...baseWorkspace,
    localePreference: "zh-CN"
  });
  mocks.listCanonicalNotesForUser.mockReset().mockResolvedValue([
    { id: "n1", title: "AGENTS.md", bodyMd: "English AGENTS body", folderPath: "OpenClaw" }
  ]);
  mocks.resolveBootstrapLocale.mockReset().mockReturnValue("zh-CN");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function makeRequest(body: unknown): NextRequest {
  return new Request("http://localhost/api/workspace/regenerate-agent-notes", {
    method: "POST",
    body: JSON.stringify(body)
  }) as unknown as NextRequest;
}

describe("POST /api/workspace/regenerate-agent-notes", () => {
  it("returns 401 when no user is authenticated", async () => {
    mocks.authState.user = null;
    const response = await POST(makeRequest({}));
    expect(response.status).toBe(401);
  });

  it("snapshots existing English canonical notes and applies Chinese bootstrap mutations", async () => {
    const response = await POST(makeRequest({}));
    const json = await (response as Response).json();
    if (response.status !== 200) {
      throw new Error(`Expected 200, got ${response.status}: ${JSON.stringify(json)}`);
    }

    expect(response.status).toBe(200);
    expect(json.locale).toBe("zh-CN");
    expect(mocks.createBackupNote).toHaveBeenCalledTimes(1);
    expect(mocks.createBackupNote).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        title: "AGENTS.md",
        originalBody: "English AGENTS body",
        backupPath: expect.stringMatching(/^OpenClaw\/_backup_\d{4}-\d{2}-\d{2}T/)
      })
    );
    expect(mocks.applyWorkspaceMutationsDirectly).toHaveBeenCalledTimes(1);
    const mutations = mocks.applyWorkspaceMutationsDirectly.mock.calls[0][1];
    expect(mutations).toHaveLength(1);
    expect(mutations.map((m: { title: string }) => m.title)).toEqual(["AGENTS.md"]);
  });

  it("skips backup creation when the user has no existing canonical notes", async () => {
    mocks.listCanonicalNotesForUser.mockResolvedValueOnce([]);
    const response = await POST(makeRequest({}));
    const json = await (response as Response).json();

    expect(response.status).toBe(200);
    expect(mocks.createBackupNote).not.toHaveBeenCalled();
    expect(mocks.applyWorkspaceMutationsDirectly).toHaveBeenCalledTimes(1);
    expect(json.backupPath).toMatch(/^OpenClaw\/_backup_\d{4}-\d{2}-\d{2}T/);
    expect(json.backedUpTitles).toEqual([]);
  });

  it("rejects regeneration when the resolved locale is English", async () => {
    mocks.resolveBootstrapLocale.mockReturnValueOnce("en");
    const response = await POST(makeRequest({}));
    expect(response.status).toBe(400);
    const json = await (response as Response).json();
    expect(json.error).toMatch(/english/i);
  });

  it("uses the locale resolved from the request and workspace, not the payload body", async () => {
    mocks.resolveBootstrapLocale.mockReturnValueOnce("zh-CN");
    await POST(makeRequest({ locale: "en" }));
    expect(mocks.applyWorkspaceMutationsDirectly.mock.calls[0][1].length).toBeGreaterThan(0);
    expect(mocks.fallbackBootstrapMutations).toHaveBeenCalledWith(expect.anything(), "zh-CN");
  });

  it("returns the backup path in the response so the UI can show it", async () => {
    const response = await POST(makeRequest({}));
    const json = await (response as Response).json();
    expect(json.backupPath).toMatch(/^OpenClaw\/_backup_\d{4}-\d{2}-\d{2}T/);
    expect(json.regeneratedTitles).toEqual(["AGENTS.md"]);
    expect(json.backedUpTitles).toEqual(["AGENTS.md"]);
  });
});
