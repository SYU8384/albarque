import {beforeEach,describe,expect,it,vi} from "vitest";
import type {ReviewPacket} from "./review-store";
const mocks=vi.hoisted(()=>({get:vi.fn(),apply:vi.fn()}));
vi.mock("./review-store",async()=>({...await vi.importActual("./review-store"),getReviewPacket:mocks.get}));
vi.mock("./workspace-mutation-store",()=>({applyWorkspaceMutationBatchTransaction:mocks.apply}));
import {getRelationshipReview,approveRelationshipReview} from "./relationship-review-store";
const stamp="2026-10-21T00:00:00.000Z";
function packet(id:string,kind="create_contact"):ReviewPacket {
 return {id,title:id,status:"pending",updatedAt:stamp,mutations:[{id:"m-"+id,kind,...(kind==="create_affiliation"?{affiliation:{personId:"mutation:m-person",organizationId:"mutation:m-org",status:"current",isPrimary:false}}:{contact:{label:id,kind:"professional",status:"active",notes:"",entityType:id==="org"?"organization":"person"}})}],proposalDependencies:[],sources:[],proposalSources:[],fieldEvidence:[],knowledgeSuggestions:[],selectedMutationIds:["m-"+id],dependencies:[],canApproveSelected:true} as unknown as ReviewPacket;
}
let packets:Record<string,ReviewPacket>;
const query:any={select:()=>query,eq:()=>Promise.resolve({data:[],error:null})};
const db={from:()=>query} as never;
const input=()=>({packets:Object.values(packets).map(p=>({id:p.id,updatedAt:p.updatedAt,selectedMutationIds:p.mutations.map(m=>m.id),requiredProposalIds:p.proposalDependencies.map(d=>d.dependsOnProposalId)})),edits:{}});
beforeEach(()=>{
 vi.clearAllMocks();packets={person:packet("person"),org:packet("org"),root:packet("root","create_affiliation")};
 packets.root.proposalDependencies=["person","org"].map(id=>({id:"d-"+id,proposalId:"root",dependsOnProposalId:id,relation:"requires",status:"pending"}));
 mocks.get.mockImplementation(async(user,id)=>{if(user!=="owner"||!packets[id])throw new Error("not found");return packets[id];});
 mocks.apply.mockResolvedValue({});
});
describe("combined relationship review",()=>{
 it("loads prerequisites within owner scope before the affiliation",async()=>{const result=await getRelationshipReview("owner","root",db);expect(result.packets.map(p=>p.id)).toEqual(["person","org","root"]);expect(result.blockedReason).toBeUndefined();expect(mocks.get.mock.calls.every(c=>c[0]==="owner")).toBe(true);});
 it("passes all original versions and edits to a single atomic transaction",async()=>{
  const submitted={...input(),edits:{"m-person":{label:"Reviewed person"},"m-root":{title:"Advisor"}}};
  await approveRelationshipReview("owner","root",submitted,db);
  expect(mocks.apply).toHaveBeenCalledTimes(1);
  const [,mutations,,options]=mocks.apply.mock.calls[0];
  expect(mutations[0].contact.label).toBe("Reviewed person");
  expect(options.reviewedMutations[0].contact.label).toBe("person");
  expect(options.reviewedPackets).toEqual(submitted.packets);
  expect(options.pendingDeleteIds).toHaveLength(3);
 });
 it("displays already-approved prerequisites as saved contacts",async()=>{
  packets.root.proposalDependencies.forEach(d=>d.status="approved");
  const from=(table:string)=>{const q:any={select:()=>q,eq:()=>q,contains:()=>q,is:()=>Promise.resolve({data:[{applied_refs:[{mutationId:"m-person",objectId:"saved-person",objectType:"relationship"},{mutationId:"m-org",objectId:"saved-org",objectType:"relationship"}]}]}),in:()=>Promise.resolve({data:[{id:"saved-person",label:"Hale",entity_type:"person"},{id:"saved-org",label:"SPSE",entity_type:"organization"}]})};return q;};
  const result=await getRelationshipReview("owner","root",{from} as never);
  expect(result.packets).toHaveLength(1);expect(result.contacts).toHaveLength(2);expect(result.contactReferences?.["m-person"]).toBe("saved-person");
 });
 it("rejects stale dependency versions before any write",async()=>{const body=input();body.packets[0].updatedAt="stale";await expect(approveRelationshipReview("owner","root",body,db)).rejects.toThrow("changed");expect(mocks.apply).not.toHaveBeenCalled();});
 it("requires every newly discovered prerequisite to be reviewed",async()=>{const body=input();packets.org.proposalDependencies=[{id:"d-new",proposalId:"org",dependsOnProposalId:"parent",relation:"requires",status:"pending"}];packets.parent=packet("parent");await expect(approveRelationshipReview("owner","root",body,db)).rejects.toThrow("changed");expect(mocks.apply).not.toHaveBeenCalled();});
 it("rejects rejected prerequisites without partial approval",async()=>{packets.root.proposalDependencies[0].status="rejected";await expect(approveRelationshipReview("owner","root",input(),db)).rejects.toThrow("unavailable");expect(mocks.apply).not.toHaveBeenCalled();});
 it("does not expose another owner's proposals",async()=>{await expect(getRelationshipReview("foreign","root",db)).rejects.toThrow("not found");expect(mocks.apply).not.toHaveBeenCalled();});
 it("retains the clarification gate",async()=>{(packets.person.mutations[0] as any).contactReconciliation={classification:"clarification"};await expect(approveRelationshipReview("owner","root",input(),db)).rejects.toThrow("clarification");expect(mocks.apply).not.toHaveBeenCalled();});
 it("rejects unrelated changes and unknown edited identities",async()=>{await expect(approveRelationshipReview("owner","root",{...input(),edits:{"m-person":{entityType:"organization"}}},db)).rejects.toThrow("Invalid");expect(mocks.apply).not.toHaveBeenCalled();});
 it("converts transaction version conflicts into a refreshable failure",async()=>{mocks.apply.mockRejectedValue(new Error("A reviewed suggestion changed"));await expect(approveRelationshipReview("owner","root",input(),db)).rejects.toThrow("Refresh");expect(mocks.apply).toHaveBeenCalledTimes(1);});
});
