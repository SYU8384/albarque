import {expect,it} from "vitest";
it("normalizes a reassessment echo of the internal task kind without dropping the packet",async()=>{
 const { parseAgentResponse }=await import("../agent-policy");
 const result=parseAgentResponse(JSON.stringify({reply:"Reassessed",citations:[],proposedMutations:[],emailWorkspaceProposal:{packetTitle:"Review",summary:"Review",reason:"Request",proposals:[{id:"original-id",kind:"create_task",reason:"Request",evidence:["Please review"],task:{title:"Review"}}]}}));
 expect(result.emailWorkspaceProposal?.proposals).toEqual([expect.objectContaining({id:"original-id",kind:"task"})]);
 expect(result.proposedMutations).toEqual([]);
});
