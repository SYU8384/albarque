import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultEmailBriefingSettings } from "@/lib/manager-routines";
const state = vi.hoisted(() => ({ rows: [] as any[], tables: [] as string[], failInsert: false, failCompletion: false, summary: vi.fn(), append: vi.fn() }));
vi.mock("./briefing-selection", () => ({ validateBriefingSelection: async () => ({ confirmed: true }) }));
vi.mock("./ai-capabilities", () => ({ requireAiAccess: async () => ({}), getAiCapabilities: async () => ({available:true}) }));
vi.mock("./email-summaries", () => ({ generateEmailSummaryReport: state.summary }));
vi.mock("./manager-conversations", () => ({ appendManagerConversationMessage: state.append, createManagerConversation: vi.fn(), updateManagerConversation: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from(table: string) {
  state.tables.push(table);
  let patch: any; let insertion: any; const filters: Array<(row: any) => boolean> = [];
  let result: any;
  const value = (row: any, key: string) => key === "settings_json->>deletedAt" ? row.settings_json?.deletedAt ?? null : row[key] ?? null;
  function execute(single = false) {
    if (result) return result;
    if (insertion) return result = state.failInsert ? {data:null,error:{message:"ledger unavailable"}} : {data:{id:"run",routine_id:"briefing",status:"running",started_at:"2026-11-03T01:00:00Z"},error:null};
    const matches = table === "manager_routines" ? state.rows.filter(row => filters.every(filter => filter(row))) : [];
    if (state.failCompletion && patch && patch.status === "succeeded") return { data: null, error: { message: "completion write failed" } };
    if (patch) matches.forEach(row => Object.assign(row,structuredClone(patch)));
    return result = {data:single ? structuredClone(matches[0] ?? null) : structuredClone(matches),error:null};
  }
  const query: any = {
    select: () => query, order: () => query, limit: () => query,
    eq: (key: string, expected: any) => {filters.push(row => value(row,key) === expected);return query;},
    or: () => {filters.push(row => !row.locked_at || Date.parse(row.locked_at) < Date.now()-15*60*1000);return query;},
    is: (key: string, expected: any) => {filters.push(row => value(row,key) === expected);return query;},
    update: (changes: any) => {patch=changes;return query;},
    insert: (changes: any) => {insertion=changes;return query;},
    maybeSingle: async () => execute(true), single: async () => execute(true),
    then: (resolve: any, reject: any) => Promise.resolve(execute()).then(resolve,reject)
  }; return query;
} }) }));
import { deleteManagerRoutine, getManagerRoutine, listManagerRoutines, runEmailBriefingRoutine, updateManagerRoutine } from "./manager-routines";
beforeEach(() => {
  state.rows=[{id:"briefing",user_id:"owner",kind:"email_briefing",title:"Research",description:"Research",status:"active",settings_json:{...defaultEmailBriefingSettings},conversation_id:"saved-conversation",next_run_at:"2026-11-04T00:00:00Z",updated_at:"2026-11-03T00:00:00Z",created_at:"2026-11-01T00:00:00Z",locked_at:null,locked_by:null}];
  state.tables=[]; state.failInsert=false; state.failCompletion=false; state.append.mockReset(); state.summary.mockReset().mockResolvedValue({id:"saved-report",title:"Research report",groups:[]});
});
describe("scheduled briefing lifecycle", () => {
  it("stops future runs and retains report/conversation ownership without deleting history", async () => {
    expect(await deleteManagerRoutine("owner","briefing")).toBe(true);
    expect(state.rows[0]).toMatchObject({status:"paused",next_run_at:null,conversation_id:"saved-conversation",settings_json:{deletedAt:expect.any(String)}});
    expect(await listManagerRoutines("owner")).toEqual([]);
    expect(await listManagerRoutines("owner",true)).toEqual([expect.objectContaining({deletedAt:expect.any(String),conversationId:"saved-conversation"})]);
    expect(new Set(state.tables)).toEqual(new Set(["manager_routines"]));
    expect(await deleteManagerRoutine("owner","briefing")).toBe(true);
    await expect(updateManagerRoutine("owner","briefing",{status:"active"})).rejects.toThrow("Briefing not found");
  });
  it("does not read or delete another owner's schedule", async () => {
    expect(await deleteManagerRoutine("other","briefing")).toBe(false);
    expect(await listManagerRoutines("other",true)).toEqual([]);
    expect(state.rows[0].status).toBe("active");
  });
  it("refuses a deleted schedule even when a queued caller has an older snapshot", async () => {
    const snapshot=(await getManagerRoutine("owner","briefing"))!;
    await deleteManagerRoutine("owner","briefing");
    await expect(runEmailBriefingRoutine("owner",snapshot)).rejects.toThrow(/running or has changed/);
    expect(state.summary).not.toHaveBeenCalled();
  });
  it("blocks deletion while generating, publishes once, and then permits deletion", async () => {
    let finish!: (report: any) => void;
    state.summary.mockImplementation(() => new Promise(resolve => { finish=resolve; }));
    const snapshot=(await getManagerRoutine("owner","briefing"))!;
    const running=runEmailBriefingRoutine("owner",snapshot);
    await vi.waitFor(() => expect(state.summary).toHaveBeenCalledTimes(1));
    await expect(deleteManagerRoutine("owner","briefing")).rejects.toThrow(/Wait for it to finish/);
    await expect(runEmailBriefingRoutine("owner",snapshot)).rejects.toThrow(/running or has changed/);
    finish({id:"saved-report",title:"Research report",groups:[]}); await running;
    expect(state.append).toHaveBeenCalledExactlyOnceWith("owner","saved-conversation","assistant","# Research report",{briefing:{routineRunId:"run",reportId:"saved-report"}});
    expect(state.rows[0].locked_at).toBeNull();
    expect(await deleteManagerRoutine("owner","briefing")).toBe(true);
  });
  it("allows deleting an expired manual claim on a paused schedule", async () => {
    state.rows[0].status="paused"; state.rows[0].locked_at=new Date(Date.now()-16*60*1000).toISOString(); state.rows[0].locked_by="interrupted";
    expect(await deleteManagerRoutine("owner","briefing")).toBe(true);
    expect((await listManagerRoutines("owner",true))[0].deletedAt).toBeTruthy();
    expect(state.summary).not.toHaveBeenCalled();
  });
  it("releases the generation lock when the run ledger fails before inference", async () => {
    state.failInsert=true;
    await expect(runEmailBriefingRoutine("owner",(await getManagerRoutine("owner","briefing"))!)).rejects.toThrow("ledger unavailable");
    expect(state.rows[0].locked_at).toBeNull(); expect(state.summary).not.toHaveBeenCalled();
  });
});

it("uses the covered-through snapshot rather than completion as the next incremental boundary", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-11-04T09:00:00Z"));
    state.summary.mockImplementation(async () => { vi.setSystemTime(new Date("2026-11-04T09:01:00Z")); return { id: "report", title: "Report", groups: [] }; });
    await runEmailBriefingRoutine("owner", (await getManagerRoutine("owner", "briefing"))!);
    expect(state.rows[0].last_run_at).toBe("2026-11-04T09:00:00.000Z");
    expect(state.summary).toHaveBeenCalledWith("owner", expect.objectContaining({ until: "2026-11-04T09:00:00.000Z" }));
  } finally { vi.useRealTimers(); }
});
it("rejects a failed completion write and releases its owned lock", async () => {
  state.failCompletion = true;
  await expect(runEmailBriefingRoutine("owner", (await getManagerRoutine("owner", "briefing"))!)).rejects.toThrow("completion write failed");
  expect(state.rows[0].locked_by).toBeNull();
});

it("does not overwrite or unlock a replacement worker after losing ownership", async () => {
  state.summary.mockImplementation(async () => { state.rows[0].locked_by = "replacement"; return { id: "report", title: "Report", groups: [] }; });
  await expect(runEmailBriefingRoutine("owner", (await getManagerRoutine("owner", "briefing"))!)).rejects.toThrow("ownership changed");
  expect(state.rows[0].locked_by).toBe("replacement"); expect(state.rows[0].last_run_at).toBeUndefined();
});
