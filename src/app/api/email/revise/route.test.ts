import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ run: vi.fn(), usage: vi.fn(), authenticated: true }));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (mocks.authenticated) return { id: "owner-1" };
    throw new Error("Authentication required.");
  },
  authApiErrorResponse: () => ({ status: 401, body: { error: "Authentication required." } }),
}));
vi.mock("@/lib/server/agent-invocation", () => ({ resolveAgentInvocation: async () => ({ run: mocks.run }) }));
vi.mock("@/lib/server/agent-usage", () => ({ recordAgentUsageEvent: mocks.usage }));
import { POST } from "./route";

function revise(text: unknown, instructions?: unknown) {
  return POST(new Request("https://example.test/api/email/revise", {
    method: "POST", body: JSON.stringify(instructions === undefined ? { text } : { text, instructions }),
  }) as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authenticated = true;
  mocks.run.mockResolvedValue({ reply: "Please review the notes.", citations: [], proposedMutations: [] });
});

it("uses a tool-free inference to return only the proposed revision", async () => {
  const response = await revise("Review the notes.");
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({ revision: "Please review the notes." });
  expect(mocks.run).toHaveBeenCalledWith(expect.objectContaining({
    userMessage: expect.stringContaining(JSON.stringify({ text: "Review the notes." })),
  }), expect.objectContaining({ disableTools: true }));
});

it("passes optional revision instructions and rejects oversized instructions", async () => {
  const response = await revise("Review the notes.", "Make it warmer and shorter.");
  expect(response.status).toBe(200);
  expect(mocks.run).toHaveBeenCalledWith(expect.objectContaining({
    userMessage: expect.stringContaining(JSON.stringify({ text: "Review the notes.", instructions: "Make it warmer and shorter." })),
  }), expect.objectContaining({ disableTools: true }));
  expect((await revise("Review the notes.", "x".repeat(4_001))).status).toBe(400);
});

it("rejects unauthenticated and invalid requests before inference", async () => {
  expect((await revise(" ")).status).toBe(400);
  expect((await revise("a".repeat(20_001))).status).toBe(400);
  mocks.authenticated = false;
  expect((await revise("Review the notes.")).status).toBe(401);
  expect(mocks.run).not.toHaveBeenCalled();
});

it("does not return the model fallback as a revision on failure", async () => {
  mocks.run.mockResolvedValue({ reply: "The request could not be completed.", error: "NATIVE_EXECUTION_FAILED" });
  const response = await revise("Review the notes.");
  expect(response.status).toBe(502);
  expect(await response.json()).not.toHaveProperty("revision");
});
