import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH as approve } from "./approve/route";
import { PATCH as reject } from "./reject/route";

const { updateMock, activateMock, archiveMock } = vi.hoisted(() => ({
  updateMock: vi.fn(),
  activateMock: vi.fn(),
  archiveMock: vi.fn()
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: vi.fn().mockResolvedValue({ id: "user-1" }),
  authApiErrorResponse: vi.fn()
}));

const labelState = {
  id: "label-1",
  status: "proposed",
  applicationMode: "auto",
  name: "Podcast guests",
  description: "Mail from potential podcast guests",
  routingInstructions: "Mail from potential podcast guests",
  counterexamples: ""
};

vi.mock("@/lib/server/email-triage-label-store", () => ({
  getEmailLabel: vi.fn().mockImplementation((_userId, id) => {
    if (id !== labelState.id) throw new Error("Not found");
    return { ...labelState };
  }),
  updateEmailLabel: updateMock.mockImplementation((_userId, _id, input) => ({
    ...labelState,
    ...input,
    applicationMode: "auto",
    defaultPriority: null,
    isHidden: false,
    isPinned: false,
    status: input.status ?? labelState.status
  }))
}));
vi.mock("@/lib/server/email-category-interpretation-lifecycle", () => ({
  activateCategoryInterpretation: activateMock,
  archiveCategoryInterpretation: archiveMock
}));

vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: vi.fn((error: Error) => ({ status: 500, body: { error: error.message } }))
}));

function makeApproveRequest(id: string, body: unknown = {}) {
  return new NextRequest(`http://localhost/api/email/labels/proposals/${id}/approve`, {
    method: "PATCH",
    body: JSON.stringify(body)
  });
}

function makeRejectRequest(id: string) {
  return new NextRequest(`http://localhost/api/email/labels/proposals/${id}/reject`, {
    method: "PATCH"
  });
}

describe("proposal approval/rejection", () => {
  beforeEach(() => {
    labelState.status = "proposed";
    activateMock.mockReset().mockResolvedValue({
      version: { id: "policy-1", status: "active" },
      label: { ...labelState, status: "active", activePolicyVersionId: "policy-1" }
    });
    archiveMock.mockReset().mockResolvedValue({ ...labelState, status: "archived" });
  });

  it("activates a simple automatic category without an interpretation gate", async () => {
    const response = await approve(makeApproveRequest("label-1"), { params: Promise.resolve({ id: "label-1" }) });
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.label).toMatchObject({
      status: "active",
      applicationMode: "auto",
      defaultPriority: null,
      isHidden: false,
      isPinned: false
    });
    expect(payload.interpretation).toBeUndefined();
  });

  it("ignores legacy advanced and recent-mail approval fields", async () => {
    const response = await approve(makeApproveRequest("label-1", {
      name: "Podcast interview guests",
      applicationMode: "manual",
      applyToRecent: true
    }), { params: Promise.resolve({ id: "label-1" }) });
    expect(response.status).toBe(200);
    expect(updateMock).toHaveBeenLastCalledWith("user-1", "label-1", expect.objectContaining({
      name: "Podcast interview guests",
      status: "active"
    }));
  });

  it("rejects a proposed label by archiving", async () => {
    const response = await reject(makeRejectRequest("label-1"), { params: Promise.resolve({ id: "label-1" }) });
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.label.status).toBe("archived");
    expect(archiveMock).toHaveBeenCalledWith("user-1", "label-1");
  });

  it("returns 409 if label is not proposed", async () => {
    labelState.status = "active";
    const response = await approve(makeApproveRequest("label-1"), { params: Promise.resolve({ id: "label-1" }) });
    expect(response.status).toBe(409);
    labelState.status = "proposed";
  });

  it("activates the interpreted policy version together with the category when policyVersionId is provided", async () => {
    activateMock.mockClear();
    updateMock.mockClear();
    const response = await approve(makeApproveRequest("label-1", { policyVersionId: "policy-1" }), {
      params: Promise.resolve({ id: "label-1" })
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      label: { status: "active", activePolicyVersionId: "policy-1" }
    });
    expect(activateMock).toHaveBeenCalledWith("user-1", "label-1", "policy-1");
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("returns 400 for non-string policyVersionId", async () => {
    const response = await approve(makeApproveRequest("label-1", { policyVersionId: 42 }), {
      params: Promise.resolve({ id: "label-1" })
    });
    expect(response.status).toBe(400);
  });

  it("does not flip the category to active when policy activation fails", async () => {
    activateMock.mockReset();
    updateMock.mockClear();
    activateMock.mockRejectedValueOnce(new Error("Policy activation unavailable."));
    const response = await approve(makeApproveRequest("label-1", { policyVersionId: "policy-1" }), {
      params: Promise.resolve({ id: "label-1" })
    });
    expect(response.status).toBe(500);
    expect(updateMock).not.toHaveBeenCalled();
  });
});
