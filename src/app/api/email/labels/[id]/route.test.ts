import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const getMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn());
const startMock = vi.hoisted(() => vi.fn());
const archiveMock = vi.hoisted(() => vi.fn());
const restoreMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: vi.fn().mockResolvedValue({ id: "user-1" }),
  authApiErrorResponse: vi.fn()
}));
vi.mock("@/lib/server/email-triage-label-store", () => ({
  getEmailLabel: getMock,
  updateEmailLabel: updateMock
}));
vi.mock("@/lib/server/email-category-interpretation-lifecycle", () => ({
  startOrReplaceCategoryInterpretation: startMock,
  archiveCategoryInterpretation: archiveMock,
  restoreCategoryInterpretation: restoreMock
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));

const active = {
  id: "label-1",
  kind: "custom",
  status: "active",
  name: "Clients",
  description: "Confirmed clients",
  routingInstructions: "Confirmed clients",
  counterexamples: "",
  activePolicyVersionId: "active-1",
  pendingPolicyVersionId: undefined
};

function request(body: unknown) {
  return new NextRequest("http://localhost/api/email/labels/label-1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

describe("PATCH /api/email/labels/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getMock.mockResolvedValue(active);
    updateMock.mockImplementation(async (_userId, _labelId, input) => ({ ...active, ...input }));
    startMock.mockResolvedValue({
      id: "pending-1",
      labelId: "label-1",
      definition: "Updated clients",
      counterexamples: "",
      status: "compiling",
      previewStatus: "pending"
    });
    archiveMock.mockResolvedValue({ ...active, status: "archived" });
    restoreMock.mockResolvedValue({ ...active, status: "active" });
  });

  it("renames and pins without clearing active or pending pointers", async () => {
    const current = { ...active, pendingPolicyVersionId: "pending-existing" };
    getMock.mockResolvedValue(current);
    updateMock.mockResolvedValue({ ...current, name: "Key clients", isPinned: true });
    const { PATCH } = await import("./route");
    const response = await PATCH(request({ name: "Key clients", isPinned: true }), {
      params: Promise.resolve({ id: "label-1" })
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      label: { activePolicyVersionId: "active-1", pendingPolicyVersionId: "pending-existing" }
    });
    expect(startMock).not.toHaveBeenCalled();
  });

  it("keeps the confirmed policy active while creating a pending replacement", async () => {
    getMock
      .mockResolvedValueOnce(active)
      .mockResolvedValueOnce({ ...active, pendingPolicyVersionId: "pending-1" });
    const { PATCH } = await import("./route");
    const response = await PATCH(request({
      routingInstructions: "Updated clients",
      counterexamples: "",
      expectedPendingVersionId: null
    }), { params: Promise.resolve({ id: "label-1" }) });
    expect(response.status).toBe(200);
    expect(startMock).toHaveBeenCalledWith("user-1", "label-1", {
      definition: "Updated clients",
      counterexamples: "",
      expectedPendingVersionId: null
    });
    expect(await response.json()).toMatchObject({
      label: { activePolicyVersionId: "active-1", pendingPolicyVersionId: "pending-1" },
      pendingVersion: { id: "pending-1" }
    });
  });

  it("rejects an ambiguous status plus definition mutation", async () => {
    const { PATCH } = await import("./route");
    const response = await PATCH(request({ status: "archived", routingInstructions: "Updated clients" }), {
      params: Promise.resolve({ id: "label-1" })
    });
    expect(response.status).toBe(400);
    expect(startMock).not.toHaveBeenCalled();
    expect(archiveMock).not.toHaveBeenCalled();
  });

  it("restores through the explicit lifecycle command", async () => {
    getMock.mockResolvedValue({ ...active, status: "archived" });
    const { PATCH } = await import("./route");
    const response = await PATCH(request({ status: "active" }), {
      params: Promise.resolve({ id: "label-1" })
    });
    expect(response.status).toBe(200);
    expect(restoreMock).toHaveBeenCalledWith("user-1", "label-1");
  });
});

it("saves manual category metadata without starting AI interpretation", async () => {
  vi.clearAllMocks();
  getMock.mockResolvedValue({...active,applicationMode:"manual"});
  updateMock.mockResolvedValue({...active,applicationMode:"manual",description:"Manual reference"});
  const { PATCH }=await import("./route");
  const response=await PATCH(request({description:"Manual reference",interpret:false}),{params:Promise.resolve({id:"label-1"})});
  expect(response.status).toBe(200);
  expect(updateMock).toHaveBeenCalledWith("user-1","label-1",expect.objectContaining({description:"Manual reference"}));
  expect(startMock).not.toHaveBeenCalled();
});