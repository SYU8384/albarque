import {describe,it,expect} from "vitest";
import {mutationDestination,projectReviewPacket,reviewHref} from "./contextual-review";
import type {ReviewPacketSummary} from "./types";
describe("contextual review projection",()=>{
 it("routes every durable mutation kind",()=>{expect(mutationDestination("create_affiliation")).toBe("relationships");expect(mutationDestination("update_calendar_item")).toBe("work");expect(mutationDestination("create_note")).toBe("knowledge");expect(mutationDestination("create_folder")).toBe("knowledge");expect(mutationDestination("email_reply")).toBe("inbox");});
 it("retains packet identity and dependencies while excluding hidden changes and memory",()=>{const packet:ReviewPacketSummary={id:"p",title:"Mixed",summary:"",reason:"",status:"pending",updatedAt:"v",mutations:[{id:"c",kind:"create_contact"},{id:"t",kind:"create_task",dependsOnMutationIds:["c"]}],selectedMutationIds:["c","t"],dependencies:[{mutationId:"t",missingSelectedDependencyIds:["c"],selected:true}],canApproveSelected:true,knowledgeSuggestions:[{id:"k",bodyMd:"Remember",reason:"",status:"suggested"}]};const projected=projectReviewPacket(packet,"work");expect(projected.id).toBe("p");expect(projected.mutations.map(m=>m.id)).toEqual(["t"]);expect(projected.selectedMutationIds).toEqual(["t"]);expect(projected.knowledgeSuggestions).toEqual([]);expect(projected.dependencies).toEqual(packet.dependencies);expect(packet.mutations).toHaveLength(2);});
 it("encodes stable item links",()=>{expect(reviewHref("relationships","a&b")).toBe("/relationships?review=a%26b&reviewKind=proposal");});
});
