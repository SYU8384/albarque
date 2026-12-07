import { beforeEach, expect, it, vi } from "vitest";
const m=vi.hoisted(()=>({google:vi.fn()}));
vi.mock("./google-calendar",()=>({deleteAlbarqueCalendarItemFromGoogle:m.google}));
import { applyWorkspaceMutationAction } from "./workspace-mutation-store";
function db(item:unknown){
 const q={select:vi.fn(),eq:vi.fn(),single:vi.fn().mockResolvedValue({data:item,error:null}),delete:vi.fn(),then:(resolve:(value:unknown)=>unknown)=>Promise.resolve(resolve({data:null,error:null}))};
 q.select.mockReturnValue(q);q.eq.mockReturnValue(q);q.delete.mockReturnValue(q);return {from:vi.fn(()=>q),q};
}
beforeEach(()=>{m.google.mockReset().mockResolvedValue({status:"deleted"});});
it("deletes an owned local event without requiring an AI or Google connection",async()=>{
 const d=db({id:"event",external_event_id:null});
 expect(await applyWorkspaceMutationAction("owner",{action:"delete_calendar_item",calendarItemId:"event"},d as never)).toEqual({appliedRefs:[]});
 expect(d.q.eq).toHaveBeenCalledWith("user_id","owner");expect(d.q.delete).toHaveBeenCalled();expect(m.google).not.toHaveBeenCalled();
});
it("does not delete another user's event",async()=>{
 const d=db(null);
 await expect(applyWorkspaceMutationAction("other",{action:"delete_calendar_item",calendarItemId:"event"},d as never)).rejects.toThrow("not found");
 expect(d.q.delete).not.toHaveBeenCalled();expect(m.google).not.toHaveBeenCalled();
});
it("preserves the local event when a synced Google deletion fails",async()=>{
 const d=db({id:"event",external_event_id:"google"});
 m.google.mockRejectedValue(new Error("provider unavailable"));
 await expect(applyWorkspaceMutationAction("owner",{action:"delete_calendar_item",calendarItemId:"event"},d as never)).rejects.toThrow("provider unavailable");
 expect(d.q.delete).not.toHaveBeenCalled();
});
