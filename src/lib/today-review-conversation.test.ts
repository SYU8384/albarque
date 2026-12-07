import {expect,it} from "vitest";
import {canReplaceReviewedProposal,explicitCcWording,parseTodayReviewTarget,suggestsWritingEmail} from "./today-review-conversation";
import type {ReviewPacketSummary} from "./types";
const packet=(id:string,extra:Partial<ReviewPacketSummary>={})=>({id,status:"pending",mutations:[{id:"mutation",kind:"create_calendar_item"}],...extra} as ReviewPacketSummary);
it("retires only a complete single-action replacement",()=>{
 expect(canReplaceReviewedProposal(packet("old"),packet("new"))).toBe(true);
 expect(canReplaceReviewedProposal(packet("old",{mutations:[{id:"a",kind:"create_calendar_item"},{id:"b",kind:"create_calendar_item"}]}),packet("new"))).toBe(false);
 expect(canReplaceReviewedProposal(packet("old",{status:"partially_approved"}),packet("new"))).toBe(false);
 expect(canReplaceReviewedProposal(packet("old"),packet("old"))).toBe(false);
 expect(canReplaceReviewedProposal(packet("old"),packet("new",{mutations:[{id:"m",kind:"create_task"}]}))).toBe(false);
});
it.each([null,{}, {kind:"email",id:"bad"},{kind:"note",id:"11111111-1111-4111-8111-111111111111"}])("rejects invalid targets %#",target=>{
 expect(()=>parseTodayReviewTarget(target)).toThrow("TODAY_REVIEW_INVALID");
});

it("uses Cc wording with a linked address and preserves ordinary uses of copying", () => {
 const linked = "[office@example.org](mailto:office@example.org)";
 expect(explicitCcWording("Email Lee, copying " + linked + ".")).toBe("Email Lee, with a Cc to " + linked + ".");
 expect(explicitCcWording("Finish copying the handouts.")).toBe("Finish copying the handouts.");
 expect(suggestsWritingEmail("Review the terms, then email your agreement.")).toBe(true);
 expect(suggestsWritingEmail("Read the attached handout.")).toBe(false);
});
