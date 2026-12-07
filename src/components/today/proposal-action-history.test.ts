import {beforeEach,expect,it} from "vitest";
import {recordTodayProposalOutcome} from "./today-state";
beforeEach(()=>localStorage.clear());
it.each(["approved","rejected"])("persists %s actions from Updates even without a mounted Today",status=>{
 recordTodayProposalOutcome({ownerId:"owner",id:"proposal",title:"Calendar review",status,updatedAt:"2026-11-09T00:00:00Z"});
 const saved=JSON.parse(localStorage.getItem("albarque:today-state:v1:owner")!);
 expect(saved[status==="approved"?"done":"dismissed"]["proposal:proposal"].title).toBe("Calendar review");
 expect(localStorage.getItem("albarque:today-state:v1:another-owner")).toBeNull();
});
it("does not complete a proposal when the duplicate answer leaves calendar approval pending",()=>{
 recordTodayProposalOutcome({ownerId:"owner",id:"proposal",title:"Calendar review",status:"pending",updatedAt:"2026-11-09T00:00:00Z"});
 expect(localStorage.length).toBe(0);
});
