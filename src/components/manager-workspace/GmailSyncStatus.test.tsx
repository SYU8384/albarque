import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("next-intl", () => ({ useLocale: () => "en" }));
import { GmailSyncStatus } from "./GmailSyncStatus";

const defaults = { lastSuccessfulSyncLabel: "September 13, 2026, 01:46", busy: false, connected: true, onSync: vi.fn() };

describe("GmailSyncStatus", () => {
  afterEach(() => {vi.unstubAllGlobals();vi.useRealTimers();});
  it("waits and retries the same cursor when Gmail is rate limited",async()=>{
    vi.useFakeTimers();
    const fetcher=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({retryAfterMs:60_000}),{status:429})).mockResolvedValueOnce(new Response(JSON.stringify({scanned:1,updated:1,unavailable:0,done:true})));
    vi.stubGlobal("fetch",fetcher);render(<GmailSyncStatus {...defaults} onRecovered={vi.fn()}/>);
    fireEvent.click(screen.getByRole("button",{name:/Gmail sync status/}));
    await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"Recover sender names"}));});
    expect(screen.getByText(/waiting for Gmail/)).toBeInTheDocument();
    await act(async()=>{await vi.advanceTimersByTimeAsync(60_000);});
    expect(screen.getByRole("button",{name:"Names recovered"})).toBeDisabled();
    expect(fetcher.mock.calls.map(call=>call[1].body)).toEqual(["{}","{}"]);
  });
  it("runs explicit recovery in resumable batches and refreshes the Inbox", async () => {
    const onRecovered=vi.fn();
    const fetcher=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({scanned:50,updated:30,unavailable:1,nextCursor:"next",cutoff:"2026-10-16T00:00:00Z",done:false}))).mockResolvedValueOnce(new Response(JSON.stringify({scanned:2,updated:1,unavailable:0,done:true})));
    vi.stubGlobal("fetch",fetcher);
    const user=userEvent.setup();render(<GmailSyncStatus {...defaults} status="healthy" onRecovered={onRecovered}/>);
    expect(fetcher).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button",{name:/Gmail sync status/}));
    await user.click(screen.getByRole("button",{name:"Recover sender names"}));
    await waitFor(()=>expect(screen.getByText(/31 names recovered; 52 messages checked; 1 unavailable/)).toBeInTheDocument());
    expect(fetcher.mock.calls[1][1].body).toBe(JSON.stringify({cursor:"next",cutoff:"2026-10-16T00:00:00Z"}));
    expect(onRecovered).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button",{name:"Names recovered"})).toBeDisabled();
  });
  it("allows retrying the same batch after a failure", async()=>{
    const fetcher=vi.fn().mockResolvedValueOnce(new Response(null,{status:502})).mockResolvedValueOnce(new Response(JSON.stringify({scanned:1,updated:1,unavailable:0,done:true})));
    vi.stubGlobal("fetch",fetcher);const user=userEvent.setup();render(<GmailSyncStatus {...defaults} onRecovered={vi.fn()}/>);
    await user.click(screen.getByRole("button",{name:/Gmail sync status/}));await user.click(screen.getByRole("button",{name:"Recover sender names"}));
    await user.click(await screen.findByRole("button",{name:"Resume sender recovery"}));
    await waitFor(()=>expect(screen.getByRole("button",{name:"Names recovered"})).toBeDisabled());
    expect(fetcher.mock.calls.map(call=>call[1].body)).toEqual(["{}","{}"]);
  });
  it("opens only on activation and stays dismissed across health updates", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<GmailSyncStatus {...defaults} status="delayed" />);
    const trigger = screen.getByRole("button", { name: /Gmail sync status/ });
    trigger.focus();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog")).toHaveFocus();
    expect(screen.getByText(/Last successful sync: September 13/)).toBeInTheDocument();
    await user.tab();
    expect(screen.getByRole("button", { name: "Sync now" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
    rerender(<GmailSyncStatus {...defaults} status="retrying" />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.keyboard(" ");
    expect(screen.getByText("Albarque will retry automatically.")).toBeInTheDocument();
    fireEvent.pointerDown(document.body, { pointerType: "touch" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    rerender(<GmailSyncStatus {...defaults} status="healthy" />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("runs manual sync and keeps open details updated without disabling the trigger", async () => {
    const onSync = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<GmailSyncStatus {...defaults} onSync={onSync} status="delayed" />);
    await user.click(screen.getByRole("button", { name: /Gmail sync status/ }));
    await user.click(screen.getByRole("button", { name: "Sync now" }));
    expect(onSync).toHaveBeenCalledTimes(1);
    rerender(<GmailSyncStatus {...defaults} onSync={onSync} status="delayed" busy />);
    expect(screen.getByRole("button", { name: "Syncing Gmail…" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Syncing…");
    await user.click(screen.getByRole("button", { name: /Gmail sync status/ }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it.each(["reauth_required", "not_connected"] as const)("keeps %s details available without offering a futile sync", async (status) => {
    const user = userEvent.setup();
    render(<GmailSyncStatus {...defaults} status={status} />);
    await user.click(screen.getByRole("button", { name: /Gmail sync status/ }));
    expect(screen.getByRole("button", { name: "Sync now" })).toBeDisabled();
  });
});
