import {describe,it,expect} from "vitest";
import {editRelationshipMutation} from "./relationship-review";
import type {ProposedWorkspaceMutation} from "./types";
const person={id:"p",kind:"create_contact",contact:{label:"Hale",localizedLabels:{"zh-CN":"何 若"},entityType:"person",kind:"other",status:"active",notes:""}} as ProposedWorkspaceMutation;
describe("relationship edits",()=>{
 it("preserves canonical identities and alternate names",()=>{const m=editRelationshipMutation(person,{label:"Prof. Hale"});expect((m as any).contact.localizedLabels).toEqual({"zh-CN":"何 若"});expect((person as any).contact.label).toBe("Hale");});
 it("edits a language-specific name without replacing other source names",()=>{const m=editRelationshipMutation(person,{"localizedLabels.zh-CN":"何若"});expect((m as any).contact.localizedLabels).toEqual({"zh-CN":"何若"});expect((m as any).contact.label).toBe("Hale");});
 it("does not allow changing targets or mutation kinds",()=>{expect(()=>editRelationshipMutation(person,{personId:"foreign"})).toThrow("Invalid");});
 it("validates names and email",()=>{expect(()=>editRelationshipMutation(person,{label:" "})).toThrow();expect(()=>editRelationshipMutation(person,{email:"invalid"})).toThrow();});
 it("does not infer an affiliation role",()=>{const m=editRelationshipMutation({id:"a",kind:"create_affiliation",affiliation:{personId:"p",organizationId:"o",status:"current",isPrimary:false}},{});expect((m as any).affiliation.title).toBeUndefined();});
});
