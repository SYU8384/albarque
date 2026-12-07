import { describe, expect, it } from "vitest";
import { orderWorkspaceMutations } from "./relationship-mutation-order";
import type { ProposedWorkspaceMutation } from "./types";
const org = (id: string, parent?: string): ProposedWorkspaceMutation => ({id,kind:"create_contact",contact:{label:id,kind:"other",status:"active",notes:"",entityType:"organization",parentOrganizationId:parent}});
describe("relationship dependency ordering", () => {
 it("orders nested organization references before their children", () => {
  expect(orderWorkspaceMutations([org("gsps","mutation:hollin"),org("hollin")]).map(m=>m.id)).toEqual(["hollin","gsps"]);
 });
 it("orders person and organization before their affiliation", () => {
  const a:ProposedWorkspaceMutation={id:"aff",kind:"create_affiliation",affiliation:{personId:"mutation:person",organizationId:"mutation:gsps",status:"current",isPrimary:false}};
  expect(orderWorkspaceMutations([a,org("gsps","mutation:hollin"),org("person"),org("hollin")]).map(m=>m.id)).toEqual(["person","hollin","gsps","aff"]);
 });
 it("rejects cyclic references before any writes",()=>expect(()=>orderWorkspaceMutations([org("a","mutation:b"),org("b","mutation:a")])).toThrow("cycle"));
 it("keeps references to independently approved dependencies for durable resolution",()=>expect(orderWorkspaceMutations([org("gsps","mutation:approved")])).toHaveLength(1));
});
it("does not interpret literal notes or source quotations as dependency references",()=>{
 const contact=org("literal");
 if(contact.kind!=="create_contact")throw Error();
 contact.contact.notes="mutation:literal";contact.evidence=["mutation:unrelated"];
 expect(orderWorkspaceMutations([contact])).toEqual([contact]);
});