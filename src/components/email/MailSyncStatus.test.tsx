import { act, fireEvent, render, screen, waitFor, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { MailAccount } from "@/lib/email-accounts";
import { MailSyncStatus } from "./MailSyncStatus";
vi.mock("next-intl",()=>({useLocale:()=>"en"}));
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();});
const account=(id:string, overrides:Partial<MailAccount>={})=>({id,email:`${id}@example.com`,provider:"gmail",transport:"gmail_api",status:"connected",enabled:true,last_sync_at:new Date().toISOString(),last_error:null,...overrides} as MailAccount);
it("uses current selected-account health rather than a retired connector",()=>{
 render(<MailSyncStatus accounts={[account("personal"),account("old",{last_error:"old failure"})]} selectedIds={["personal"]} error={false} refresh={vi.fn()} onSynced={vi.fn()}/>);
 fireEvent.click(screen.getByRole("button",{name:"Mail sync status: Checked recently"}));
 expect(screen.getByText("personal@example.com")).toBeInTheDocument();
 expect(screen.queryByText("old@example.com")).not.toBeInTheDocument();
 expect(screen.queryByText("Retrying")).not.toBeInTheDocument();
});
it("keeps stale status visible when the health read fails",()=>{
 render(<MailSyncStatus accounts={[account("personal")]} selectedIds={[]} error={true} refresh={vi.fn()} onSynced={vi.fn()}/>);
 fireEvent.click(screen.getByRole("button",{name:"Mail sync status: Status unavailable"}));
 expect(screen.getByRole("alert")).toHaveTextContent("may be outdated");
});
it("syncs only the selected active mailbox and refreshes Following after success",async()=>{
 const fetcher=vi.fn().mockResolvedValue(new Response("{}",{status:200}));vi.stubGlobal("fetch",fetcher);
 const refresh=vi.fn().mockResolvedValue(undefined),synced=vi.fn();
 render(<MailSyncStatus accounts={[account("personal"),account("work")]} selectedIds={["work"]} error={false} refresh={refresh} onSynced={synced}/>);
 fireEvent.click(screen.getByRole("button",{name:/Mail sync status/}));fireEvent.click(screen.getByRole("button",{name:"Sync now"}));
 await waitFor(()=>expect(synced).toHaveBeenCalledOnce());
 expect(fetcher).toHaveBeenCalledOnce();expect(fetcher.mock.calls[0][0]).toBe("/api/email/accounts/work/sync");
 expect(refresh).toHaveBeenCalled();expect(screen.getByRole("button",{name:"Sync now"})).toBeEnabled();
});
it("reports a partial sync failure without hiding successful account checks",async()=>{
 vi.stubGlobal("fetch",vi.fn().mockResolvedValueOnce(new Response("{}",{status:503})).mockResolvedValueOnce(new Response("{}",{status:200})));
 render(<MailSyncStatus accounts={[account("personal"),account("work")]} selectedIds={[]} error={false} refresh={vi.fn().mockResolvedValue(undefined)} onSynced={vi.fn()}/>);
 fireEvent.click(screen.getByRole("button",{name:/Mail sync status/}));fireEvent.click(screen.getByRole("button",{name:"Sync now"}));
 await waitFor(()=>expect(screen.getByRole("alert")).toHaveTextContent("Some accounts could not sync"));
 expect(fetch).toHaveBeenCalledTimes(2);
});
it("refreshes account health on focus and once per visible minute",()=>{
 vi.useFakeTimers();const refresh=vi.fn().mockResolvedValue(undefined);
 render(<MailSyncStatus accounts={[account("personal")]} selectedIds={[]} error={false} refresh={refresh} onSynced={vi.fn()}/>);
 fireEvent.focus(window);expect(refresh).toHaveBeenCalledOnce();
 act(()=>vi.advanceTimersByTime(60000));expect(refresh).toHaveBeenCalledTimes(2);
});
