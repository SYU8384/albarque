import { beforeEach, describe, expect, it, vi } from "vitest";

const enqueue = vi.hoisted(() => vi.fn(async () => ({ enqueued: true, duplicate: false })));
vi.mock("./email-triage", () => ({ enqueueEmailTriageJob: enqueue }));

import { readSenderWithAi, senderProfileAddress, senderReadsWithAi, stopReadingSenderWithAi } from "./email-sender-ai";

/** A query that records its filters and answers with `result`. */
function query(result: unknown) {
  const q: Record<string, ReturnType<typeof vi.fn>> = {};
  for (const name of ["select", "eq", "in", "order", "update", "limit"]) q[name] = vi.fn(() => q);
  q.maybeSingle = vi.fn(async () => result);
  q.upsert = vi.fn(async () => ({ error: null }));
  (q as unknown as { then: unknown }).then = (resolve: (value: unknown) => unknown) => resolve(result);
  return q;
}

describe("reading a newsletter sender with AI", () => {
  beforeEach(() => enqueue.mockClear());

  it("keys a sender by their normalized address", () => {
    expect(senderProfileAddress({ sender: "Shop News <News@Shop.example>" })).toBe("news@shop.example");
    expect(senderProfileAddress({ sender: "x", normalized_from_email: "a@b.example" })).toBe("a@b.example");
  });

  it("reads the sender's choice from their profile", async () => {
    const profiles = query({ data: { read_with_ai: true }, error: null });
    const db = { from: vi.fn(() => profiles) } as never;
    expect(await senderReadsWithAi("u1", { sender: "News <news@shop.example>" }, db)).toBe(true);
    expect(profiles.eq).toHaveBeenCalledWith("identity_value", "news@shop.example");
    expect(await senderReadsWithAi("u1", { sender: "" }, db)).toBe(false);
  });

  it("remembers the sender and reads the open email again", async () => {
    const messages = query({ data: { sender: "News <news@shop.example>", normalized_from_email: null }, error: null });
    const profiles = query({ error: null });
    const db = { from: vi.fn((table: string) => table === "email_messages" ? messages : profiles) } as never;
    expect(await readSenderWithAi("u1", "m1", db)).toEqual({ sender: "news@shop.example", retriaged: true });
    expect(profiles.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: "u1", identity_type: "sender", identity_value: "news@shop.example", read_with_ai: true }),
      { onConflict: "user_id,identity_type,identity_value" },
    );
    expect(enqueue).toHaveBeenCalledWith("u1", "m1", "inbound", db);
  });

  it("says whether the open email is read again when a triage job already exists", async () => {
    const messages = query({ data: { sender: "news@shop.example" }, error: null });
    const profiles = query({ error: null });
    let jobs = query({ data: [{ status: "pending" }], error: null });
    const db = { from: vi.fn((table: string) => table === "email_messages" ? messages : table === "email_triage_jobs" ? jobs : profiles) } as never;
    enqueue.mockResolvedValueOnce({ enqueued: false, duplicate: true });
    expect(await readSenderWithAi("u1", "m1", db)).toEqual({ sender: "news@shop.example", retriaged: true });
    jobs = query({ data: [], error: null });
    enqueue.mockResolvedValueOnce({ enqueued: false, duplicate: true });
    expect(await readSenderWithAi("u1", "m1", db)).toEqual({ sender: "news@shop.example", retriaged: false });
    enqueue.mockResolvedValueOnce({ enqueued: false, duplicate: false });
    expect(await readSenderWithAi("u1", "m1", db)).toEqual({ sender: "news@shop.example", retriaged: false });
  });

  it("refuses a sender key longer than Settings can stop", async () => {
    const messages = query({ data: { sender: `${"a".repeat(320)}@x.example` }, error: null });
    const profiles = query({ error: null });
    const db = { from: vi.fn((table: string) => table === "email_messages" ? messages : profiles) } as never;
    await expect(readSenderWithAi("u1", "m1", db)).rejects.toThrow("no sender address");
    expect(profiles.upsert).not.toHaveBeenCalled();
  });

  it("stops reading a sender with AI", async () => {
    const profiles = query({ error: null });
    const db = { from: vi.fn(() => profiles) } as never;
    expect(await stopReadingSenderWithAi("u1", " News@Shop.example ", db)).toEqual({ sender: "news@shop.example" });
    expect(profiles.update).toHaveBeenCalledWith(expect.objectContaining({ read_with_ai: false }));
  });
});
