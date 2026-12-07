vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  apply: vi.fn(),
  binding: vi.fn(),
  workspace: vi.fn(),
}));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => ({ id: "u1" }),
  authApiErrorResponse: () => undefined,
}));
vi.mock("@/lib/agent-runtime", () => ({
  selectAgentRuntime: () => ({ id:"openclaw",run: mocks.run }),
}));
vi.mock("@/lib/server/canonical-memory", () => ({
  applyMemoryTopicMutations: mocks.apply,
}));
vi.mock("@/lib/server/openclaw-bindings", () => ({
  ensureOpenClawUserBinding: mocks.binding,
}));
vi.mock("@/lib/server/workspace-store", () => ({
  getWorkspaceForUser: mocks.workspace,
}));

import { POST } from "./route";

describe("POST /api/memory/compose", () => {
  beforeEach(() => {
    mocks.binding
      .mockReset()
      .mockResolvedValue({ agentId: "agent-1", workspaceSlug: "u-1" });
    mocks.workspace
      .mockReset()
      .mockResolvedValue({ canonicalMemoryEntries: [], localePreference: "en" });
    mocks.run
      .mockReset()
      .mockResolvedValue({
        reply: "Updated Musical interests.",
        memoryTopicMutations: [
          {
            kind: "create",
            title: "Musical interests",
            bodyMd: "You enjoy playing violin and guitar.",
          },
        ],
      });
    mocks.apply
      .mockReset()
      .mockResolvedValue([
        {
          kind: "create",
          entry: { id: "entry-1", topicTitle: "Musical interests" },
        },
      ]);
  });

  it("uses the manager runtime for an explicit natural-language request and returns Undo data", async () => {
    const response = await POST(
      new NextRequest("http://test.local/api/memory/compose", {
        method: "POST",
        body: JSON.stringify({
          instruction: "I enjoy playing violin and guitar.",
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "manage_memory",
        userMessage: "I enjoy playing violin and guitar.",
      }),
      {
        userId: "u1",
        openClawAgentId: "agent-1",
        openClawWorkspaceSlug: "u-1",
      },
    );
    expect(mocks.apply).toHaveBeenCalledWith(
      "u1",
      expect.arrayContaining([
        expect.objectContaining({ kind: "create", title: "Musical interests" }),
      ]),
    );
    await expect(response.json()).resolves.toMatchObject({
      changes: [
        {
          id: "entry-1",
          title: "Musical interests",
          undo: { status: "deleted" },
        },
      ],
    });
  });

  it("rejects an empty instruction without invoking the runtime", async () => {
    const response = await POST(
      new NextRequest("http://test.local/api/memory/compose", {
        method: "POST",
        body: JSON.stringify({ instruction: " " }),
      }),
    );
    expect(response.status).toBe(400);
    expect(mocks.run).not.toHaveBeenCalled();
  });
});
