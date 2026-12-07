import { describe, expect, it } from "vitest";
import { protectedPersonalRequest } from "./personal-request-safeguard";
const quote = "Could you please look over the short version of a questionnaire and share your view as an urban planner?";
const input = { queue:"needs_reply", disposition:"inbox", reason:"This is a new routine request for a questionnaire review, not a material update.",
  excerpts:[quote], incomingAt:"2026-11-16T06:44:56Z", latestIncomingId:"message", messageId:"message", latestOutgoingAt:"2026-11-15T16:07:05Z", complete:true };
describe("protected personal requests",()=>{
 it("recognizes the exact routine-skip failure",()=>{expect(protectedPersonalRequest(input)).toEqual({excerpt:0,quote});expect(protectedPersonalRequest({...input,reason:"no_material_change"})).toEqual({excerpt:0,quote});});
 it("does not resurrect handled, repeated, bulk, stale or uncertain requests",()=>{
  for(const change of [{reason:"Already handled"},{reason:"Previously published"},{queue:"fyi"},{disposition:"trash"},{complete:false},
   {latestIncomingId:"newer"},{latestOutgoingAt:"2026-11-17T00:00:00Z"},{excerpts:["Please verify your email address."]},
   {excerpts:["Dear subscribers, could you please review our newsletter?"]}])
   expect(protectedPersonalRequest({...input,...change})).toBeUndefined();
 });
});