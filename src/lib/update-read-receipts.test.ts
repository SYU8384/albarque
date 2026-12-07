import { expect, it, vi } from "vitest";
const m=vi.hoisted(()=>({patch:vi.fn()}));
import { acknowledgeUpdateRead as acknowledge } from "./update-read-receipts";
const updates={patch:m.patch} as never;
const acknowledgeUpdateRead=(owner:string,message:string)=>acknowledge(updates,owner,message);
it("coalesces list and reader receipts for one owner and exact publication",async()=>{
 let resolve!:(value:unknown)=>void;m.patch.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
 const first=acknowledgeUpdateRead("first","publication"),second=acknowledgeUpdateRead("first","publication");
 expect(first).toBe(second);expect(m.patch).toHaveBeenCalledTimes(1);
 resolve({});await first;expect(m.patch).toHaveBeenCalledTimes(1);
 m.patch.mockResolvedValue({});await acknowledgeUpdateRead("second","publication");await acknowledgeUpdateRead("first","new-publication");
 expect(m.patch).toHaveBeenCalledTimes(3);
});
it("does not cache failed receipts and permits reconnect or focus retry",async()=>{
 m.patch.mockRejectedValueOnce(new Error("offline"));
 await expect(acknowledgeUpdateRead("retry-owner","retry-publication")).rejects.toThrow("offline");
 m.patch.mockResolvedValue({});await acknowledgeUpdateRead("retry-owner","retry-publication");
 expect(m.patch).toHaveBeenLastCalledWith({action:"read",messageId:"retry-publication"});
});
