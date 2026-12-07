import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), from: vi.fn(), source: vi.fn(), upsert: vi.fn(), task: vi.fn(), eq: vi.fn(),
}));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: mocks.auth,
  authApiErrorResponse: () => undefined,
}));
vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => ({ from: mocks.from }),
}));
import { GET, POST, DELETE } from "./route";

const owner = "5a178c96-b455-4bb2-8f8b-71633dd928af";
const email = "33ed2228-d510-4340-8327-b04520c5a4c8";
const validBody = { title: "Follow up: Handouts", deadlineDate: "2026-11-13", expectedOwnerId: owner };

function request(body: unknown = validBody) {
  return POST(new NextRequest("http://localhost/api/email/messages/" + email + "/follow-up-task", {
    method: "POST", body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: email }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ id: owner });
  mocks.source.mockResolvedValue({ data: { id: email, triage_disposition: "inbox" } });
  mocks.task.mockResolvedValue({
    data: { id: "task", title: validBody.title, deadline_date: validBody.deadlineDate,
      source_email_message_id: email, updated_at: "2026-11-12T00:00:00Z" },
  });
  mocks.from.mockImplementation(table => table === "email_messages"
    ? { select: () => ({ eq: mocks.eq }) }
    : { upsert: mocks.upsert });
  mocks.eq.mockReturnValue({ eq: mocks.eq, maybeSingle: mocks.source });
  mocks.upsert.mockReturnValue({ select: () => ({ single: mocks.task }) });
});

it("saves the owned source and date with one stable task ID across retries", async () => {
  const first = await request();
  expect(first.status).toBe(200);
  await expect(first.json()).resolves.toMatchObject({ task: {
    title: validBody.title, deadlineDate: validBody.deadlineDate, sourceEmailMessageId: email, owner: "user",
  } });
  await request({ ...validBody, deadlineDate: "2026-11-14" });
  expect(mocks.eq).toHaveBeenCalledWith("user_id", owner);
  expect(mocks.upsert).toHaveBeenCalledTimes(2);
  const [original, rescheduled] = mocks.upsert.mock.calls.map(([row]) => row);
  expect(original).toMatchObject({ user_id: owner, source_email_message_id: email, deadline_date: validBody.deadlineDate });
  expect(rescheduled).toMatchObject({ id: original.id, deadline_date: "2026-11-14" });
});

it("rejects a stale account or invalid date before writing", async () => {
  expect((await request({ ...validBody, expectedOwnerId: "different" })).status).toBe(409);
  expect((await request({ ...validBody, deadlineDate: "2026-11-31" })).status).toBe(400);
  expect(mocks.from).not.toHaveBeenCalled();
});

it.each([null, { id: email, triage_disposition: "trash" }])("rejects an unavailable source", async data => {
  mocks.source.mockResolvedValue({ data });
  expect((await request()).status).toBe(404);
  expect(mocks.upsert).not.toHaveBeenCalled();
});

it("reads and clears only the signed-in owner's open manual follow-up", async () => {
  const update = vi.fn();
  const chain = { eq: vi.fn(), in: vi.fn(), maybeSingle: vi.fn().mockResolvedValue({ data: { deadline_date: validBody.deadlineDate } }) };
  chain.eq.mockReturnValue(chain);
  chain.in.mockReturnValue(chain);
  update.mockReturnValue(chain);
  mocks.from.mockReturnValue({ select: () => chain, update });
  const url = "http://localhost/api/email/messages/" + email + "/follow-up-task";
  const ctx = { params: Promise.resolve({ id: email }) };
  const read = await GET(new NextRequest(url), ctx);
  await expect(read.json()).resolves.toEqual({ date: validBody.deadlineDate });
  const taskId = chain.eq.mock.calls.find(([key]) => key === "id")![1];
  const clear = (expectedOwnerId: string) => DELETE(new NextRequest(url, { method: "DELETE", body: JSON.stringify({ expectedOwnerId }) }), ctx);
  expect((await clear("another-owner")).status).toBe(409);
  expect(update).not.toHaveBeenCalled();
  await expect((await clear(owner)).json()).resolves.toEqual({ taskId });
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ status: "dismissed", deadline_date: null }));
  expect(chain.eq.mock.calls.slice(-2)).toEqual([["user_id", owner], ["id", taskId]]);
  expect(chain.in).toHaveBeenLastCalledWith("status", ["open", "in_progress", "waiting"]);
});
