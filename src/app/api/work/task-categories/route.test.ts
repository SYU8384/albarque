import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const requireAuthenticatedUserMock = vi.hoisted(() => vi.fn());
const authApiErrorResponseMock = vi.hoisted(() => vi.fn(() => null));
const createSupabaseAdminMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: requireAuthenticatedUserMock,
  authApiErrorResponse: authApiErrorResponseMock
}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: createSupabaseAdminMock }));

import { GET, PUT } from "./route";

describe("/api/work/task-categories", () => {
  const upsertMock = vi.fn(async () => ({ error: null }));
  const selectQuery = {
    eq: vi.fn(),
    order: vi.fn(async () => ({ data: [], error: null }))
  };

  beforeEach(() => {
    vi.clearAllMocks();
    requireAuthenticatedUserMock.mockResolvedValue({ id: "user-1" });
    selectQuery.eq.mockReturnValue(selectQuery);
    createSupabaseAdminMock.mockReturnValue({
      from: vi.fn((table: string) => table === "workspace_task_categories"
        ? { select: () => selectQuery, upsert: upsertMock }
        : selectQuery)
    });
  });

  it("returns the seven defaults when nothing is saved", async () => {
    const response = await GET(new NextRequest("http://localhost"));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.categories).toHaveLength(7);
    expect(body.categories.map((category: { key: string }) => category.key)).toEqual([
      "work", "personal", "health", "social", "appointment", "travel", "other"
    ]);
  });

  it("rejects custom category keys", async () => {
    const response = await PUT(new NextRequest("http://localhost/api/work/task-categories", {
      method: "PUT",
      body: JSON.stringify({ key: "custom-thing", label: "Custom", colorHex: "#112233" })
    }));
    expect(response.status).toBe(400);
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it("saves a label and Google color override for a default category", async () => {
    const response = await PUT(new NextRequest("http://localhost/api/work/task-categories", {
      method: "PUT",
      body: JSON.stringify({ key: "work", label: "Studio", googleColorId: "4", colorHex: "#3c78d8" })
    }));
    expect(response.status).toBe(200);
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: "user-1", key: "work", label: "Studio", google_color_id: "4", color_hex: "#3c78d8" }),
      { onConflict: "user_id,key" }
    );
  });

  it("rejects invalid colors and blank labels", async () => {
    const badColor = await PUT(new NextRequest("http://localhost/api/work/task-categories", {
      method: "PUT",
      body: JSON.stringify({ key: "work", label: "Work", colorHex: "red" })
    }));
    expect(badColor.status).toBe(400);
    const blankLabel = await PUT(new NextRequest("http://localhost/api/work/task-categories", {
      method: "PUT",
      body: JSON.stringify({ key: "work", label: "  ", colorHex: "#112233" })
    }));
    expect(blankLabel.status).toBe(400);
  });
});
