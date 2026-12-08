import { describe, expect, it, vi } from "vitest";
import { alwaysShowSenderImages, remoteImageDecider, remoteImagePolicyFromQuery } from "./email-remote-images";

function profilesDb(profiles: Record<string, unknown>[]) {
  const query = { select: vi.fn(() => query), eq: vi.fn(() => query), in: vi.fn(async () => ({ data: profiles, error: null })) };
  return { db: { from: vi.fn(() => query) } as never, query };
}

describe("remote images", () => {
  it("reads the query option", () => {
    expect(remoteImagePolicyFromQuery("hide")).toBe(false);
    expect(remoteImagePolicyFromQuery("show")).toBe(true);
    expect(remoteImagePolicyFromQuery(null)).toBe("auto");
  });

  it("shows images only for known senders and never for spam", async () => {
    const { db, query } = profilesDb([
      { identity_value: "friend@example.com", replies_sent: 2, spam_marks: 0, not_spam_marks: 0, work_created: 0, relationship_id: null, show_remote_images: false },
      { identity_value: "news@example.com", replies_sent: 0, spam_marks: 0, not_spam_marks: 0, work_created: 0, relationship_id: null, show_remote_images: true },
      { identity_value: "seen@example.com", replies_sent: 0, spam_marks: 0, not_spam_marks: 0, work_created: 0, relationship_id: null, show_remote_images: false },
    ]);
    const rows = [
      { sender: "Friend <friend@example.com>" },
      { sender: "news@example.com", normalized_from_email: "news@example.com" },
      { sender: "seen@example.com" },
      { sender: "stranger@example.com" },
      { sender: "friend@example.com", triage_disposition: "spam" },
      { sender: "me@example.com", direction: "outgoing" },
    ];
    const show = await remoteImageDecider("u1", rows, "auto", db);
    expect(rows.map(show)).toEqual([true, true, false, false, false, true]);
    expect(query.in).toHaveBeenCalledWith("identity_value", ["friend@example.com", "news@example.com", "seen@example.com", "stranger@example.com"]);
  });

  it("does not look senders up when the reader chose", async () => {
    const { db, query } = profilesDb([]);
    expect((await remoteImageDecider("u1", [{ sender: "a@b.c" }], true, db))({ sender: "a@b.c" })).toBe(true);
    expect((await remoteImageDecider("u1", [{ sender: "a@b.c" }], false, db))({ direction: "outgoing" })).toBe(false);
    expect(query.in).not.toHaveBeenCalled();
  });

  it("remembers to always show a sender's images", async () => {
    const upsert = vi.fn(async () => ({ error: null }));
    const message = { select: vi.fn(() => message), eq: vi.fn(() => message), maybeSingle: vi.fn(async () => ({ data: { sender: "News <News@Example.com>", normalized_from_email: null }, error: null })) };
    const db = { from: vi.fn((table: string) => table === "email_messages" ? message : { upsert }) } as never;
    await expect(alwaysShowSenderImages("u1", "m1", db)).resolves.toEqual({ sender: "news@example.com" });
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ user_id: "u1", identity_type: "sender", identity_value: "news@example.com", show_remote_images: true }), { onConflict: "user_id,identity_type,identity_value" });
  });
});
