import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authState: {
    user: { id: "u1", email: "u@x" } as { id: string; email: string } | null,
  },
  getReviewPacket: vi.fn(),
  updateReviewPacket: vi.fn(),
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
    if (
      error instanceof Error &&
      error.message === "Authentication required."
    ) {
      return { status: 401, body: { error: error.message } };
    }
    return undefined;
  },
}));

vi.mock("@/lib/server/review-store", () => ({
  getReviewPacket: mocks.getReviewPacket,
  updateReviewPacket: mocks.updateReviewPacket,
  reviewApiErrorResponse: (error: unknown) => {
    if (error instanceof Error && error.name === "ReviewPacketNotFoundError") {
      return { status: 404, body: { error: error.message } };
    }
    return {
      status: 500,
      body: { error: error instanceof Error ? error.message : String(error) },
    };
  },
}));

import { GET, PATCH } from "./route";

beforeEach(() => {
  mocks.authState.user = { id: "u1", email: "u@x" };
  mocks.getReviewPacket.mockReset().mockResolvedValue({ id: "packet-1" });
  mocks.updateReviewPacket
    .mockReset()
    .mockResolvedValue({ id: "packet-1", status: "approved" });
});

describe("GET /api/review/[id]", () => {
  it("returns one review packet for the authenticated user", async () => {
    const response = await GET(
      new Request("http://localhost/api/review/packet-1") as never,
      {
        params: Promise.resolve({ id: "packet-1" }),
      },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      packet: { id: "packet-1" },
    });
    expect(mocks.getReviewPacket).toHaveBeenCalledWith("u1", "packet-1");
  });

  it("maps review store not-found errors", async () => {
    const error = new Error("Review packet missing.");
    error.name = "ReviewPacketNotFoundError";
    mocks.getReviewPacket.mockRejectedValue(error);

    const response = await GET(
      new Request("http://localhost/api/review/missing") as never,
      {
        params: Promise.resolve({ id: "missing" }),
      },
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: "Review packet missing.",
    });
  });
});

describe("PATCH /api/review/[id]", () => {
  it("passes packet actions to the review store", async () => {
    const response = await PATCH(
      new Request("http://localhost/api/review/packet-1", {
        method: "PATCH",
        body: JSON.stringify({
          action: "approve_selected",
          selectedMutationIds: ["mut-1"],
        }),
      }) as never,
      { params: Promise.resolve({ id: "packet-1" }) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      id: "packet-1",
      status: "approved",
    });
    expect(mocks.updateReviewPacket).toHaveBeenCalledWith("u1", "packet-1", {
      action: "approve_selected",
      selectedMutationIds: ["mut-1"],
    });
  });
});
