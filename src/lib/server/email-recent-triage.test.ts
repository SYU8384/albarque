import { describe, expect, it, vi } from "vitest";
import { discoverRecentMailTriage, parseRecentTriageDays, recentMailTriageStatus, requestRecentMailTriage, requestRecentMailTriageAfterConnect } from "./email-recent-triage";

vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => { throw new Error("tests pass a db"); } }));

describe("recent-mail triage requests", () => {
  it.each([[0, 0], [3, 3], [7, 7], [14, undefined], [30, undefined], ["7", undefined], [null, undefined]])("parses %j as %j", (input, expected) => {
    expect(parseRecentTriageDays(input)).toBe(expected);
  });
  it("calls the owner-scoped request function, and never for 0", async () => {
    const rpc = vi.fn(async () => ({ data: "accepted", error: null }));
    expect(await requestRecentMailTriage("owner", "account-1", 7, { rpc } as never)).toBe("accepted");
    expect(rpc).toHaveBeenCalledWith("om_request_email_recent_triage", { p_user: "owner", p_account: "account-1", p_days: 7 });
    // An accepted request is also recorded for the first-run measurement (names and times only).
    expect(rpc).toHaveBeenCalledWith("om_record_product_event", { p_user: "owner", p_kind: "recent_sort_requested" });
    expect(await requestRecentMailTriage("owner", "account-1", 0, { rpc } as never)).toBe("skipped");
    expect(rpc).toHaveBeenCalledTimes(2);
  });
  it("records the sort request only when it was accepted", async () => {
    const rpc = vi.fn(async () => ({ data: "request_limit", error: null }));
    expect(await requestRecentMailTriage("owner", "account-1", 7, { rpc } as never)).toBe("request_limit");
    expect(rpc).toHaveBeenCalledOnce();
  });
  it("never fails a connection when the request cannot be recorded", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: "down" } }));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(requestRecentMailTriageAfterConnect("owner", "account-1", 3, { rpc } as never)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    await requestRecentMailTriageAfterConnect("owner", "account-1", undefined, { rpc } as never);
    expect(rpc).toHaveBeenCalledOnce();
  });
  it("reads status and cancels through one function", async () => {
    const rpc = vi.fn(async () => ({ data: { status: "cancelled" }, error: null }));
    expect(await recentMailTriageStatus("owner", "account-1", { cancel: true }, { rpc } as never)).toEqual({ status: "cancelled" });
    expect(rpc).toHaveBeenCalledWith("om_email_recent_triage_status", { p_user: "owner", p_account: "account-1", p_cancel: true });
  });
  it("discovers with a bounded open-job limit", async () => {
    const rpc = vi.fn(async () => ({ data: { requests: 2, queued: 5 }, error: null }));
    expect(await discoverRecentMailTriage({ rpc } as never)).toEqual({ requests: 2, queued: 5 });
    expect(rpc).toHaveBeenCalledWith("om_discover_email_recent_triage", { p_limit: 10 });
  });
});
