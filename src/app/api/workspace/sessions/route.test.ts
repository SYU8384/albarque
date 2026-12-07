import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  authState: { user: { id: "u1", email: "u@x" } as { id: string; email: string } | null },
  supabase: {
    result: { data: { id: "s1" } as { id: string } | null, error: null as { message: string } | null },
    calls: [] as Array<{ method: string; args: unknown[] }>
  }
}));

vi.mock("@/lib/server/supabase-server", () => {
  function makeChain() {
    const chain: Record<string, unknown> = {};
    for (const method of ["from", "update", "eq", "select"] as const) {
      chain[method] = vi.fn((...args: unknown[]) => {
        mocks.supabase.calls.push({ method, args });
        return chain;
      });
    }
    chain.single = vi.fn(async () => mocks.supabase.result);
    return chain;
  }

  return {
    requireAuthenticatedUser: async () => {
      if (!mocks.authState.user) {
        const err = new Error("Authentication required.");
        err.name = "AuthRequiredError";
        throw err;
      }
      return mocks.authState.user;
    },
    authApiErrorResponse: (error: unknown) => {
      if (error instanceof Error && error.message === "Authentication required.") {
        return { status: 401, body: { error: error.message } };
      }
      return undefined;
    },
    createSupabaseServerClient: async () => makeChain()
  };
});

import { POST } from "./route";

beforeEach(() => {
  mocks.authState.user = { id: "u1", email: "u@x" };
  mocks.supabase.result = { data: { id: "s1" }, error: null };
  mocks.supabase.calls = [];
});

afterEach(() => {
  vi.useRealTimers();
});

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/workspace/sessions", {
    method: "POST",
    body: JSON.stringify(body)
  });
}

describe("POST /api/workspace/sessions", () => {
  it("persists LCM patch and returns { ok: true, sessionId } on happy path", async () => {
    const req = makeReq({
      sessionId: "s1",
      patch: {
        lastRotatedAt: "2026-06-03T00:00:00Z",
        messageCount: 42,
        doctorWarnings: ["context drift"]
      }
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, sessionId: "s1" });

    const methods = mocks.supabase.calls.map((c) => c.method);
    expect(methods).toEqual(["from", "update", "eq", "eq", "select"]);
    const fromCall = mocks.supabase.calls.find((c) => c.method === "from");
    expect(fromCall?.args[0]).toBe("agent_sessions");
    const updateCall = mocks.supabase.calls.find((c) => c.method === "update");
    const updateArg = updateCall?.args[0] as Record<string, unknown>;
    expect(updateArg.last_rotated_at).toBe("2026-06-03T00:00:00Z");
    expect(updateArg.message_count).toBe(42);
    expect(updateArg.doctor_warnings).toEqual(["context drift"]);
    expect(typeof updateArg.updated_at).toBe("string");
    const eqCalls = mocks.supabase.calls.filter((c) => c.method === "eq");
    expect(eqCalls[0].args).toEqual(["id", "s1"]);
    expect(eqCalls[1].args).toEqual(["user_id", "u1"]);
    const selectCall = mocks.supabase.calls.find((c) => c.method === "select");
    expect(selectCall?.args[0]).toBe("id");
  });

  it("normalises null/empty patch fields to column-safe defaults", async () => {
    const req = makeReq({ sessionId: "s1", patch: {} });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const updateCall = mocks.supabase.calls.find((c) => c.method === "update");
    const updateArg = updateCall?.args[0] as Record<string, unknown>;
    expect(updateArg.last_rotated_at).toBeNull();
    expect(updateArg.message_count).toBeNull();
    expect(updateArg.doctor_warnings).toEqual([]);
  });

  it("returns 400 when sessionId is missing", async () => {
    const req = makeReq({ patch: { messageCount: 1 } });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/sessionId/);
    expect(mocks.supabase.calls).toHaveLength(0);
  });

  it("returns 400 when sessionId is not a string", async () => {
    const req = makeReq({ sessionId: 123, patch: {} });
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(mocks.supabase.calls).toHaveLength(0);
  });

  it("returns 400 when patch is missing", async () => {
    const req = makeReq({ sessionId: "s1" });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/patch/);
    expect(mocks.supabase.calls).toHaveLength(0);
  });

  it("returns 400 when patch is not an object", async () => {
    const req = makeReq({ sessionId: "s1", patch: "nope" });
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(mocks.supabase.calls).toHaveLength(0);
  });

  it("returns 404 with the supabase error message when update fails", async () => {
    mocks.supabase.result = {
      data: null,
      error: { message: "Row not found" }
    };
    const req = makeReq({ sessionId: "s-missing", patch: { messageCount: 5 } });
    const res = await POST(req);
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("Row not found");
  });

  it("returns 404 when update resolves to no data and no error (RLS or wrong owner)", async () => {
    mocks.supabase.result = { data: null, error: null };
    const req = makeReq({ sessionId: "s-other", patch: { messageCount: 5 } });
    const res = await POST(req);
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/not found/i);
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.authState.user = null;
    const req = makeReq({ sessionId: "s1", patch: { messageCount: 1 } });
    const res = await POST(req);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toContain("Authentication required");
    expect(mocks.supabase.calls).toHaveLength(0);
  });
});
