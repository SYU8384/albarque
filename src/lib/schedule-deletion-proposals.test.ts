import {expect,it} from "vitest";
import {scheduleDeletionProposals} from "./schedule-deletion-proposals";
const event={id:"google:instance",seriesId:"series",title:"Seminar",startsAt:"2026-11-19T10:40:00+09:00"};
const sources:any=[{type:"calendar",id:"calendar",title:"Calendar",excerpts:[JSON.stringify(event)]},{type:"email",id:"mail",title:"Schedule",excerpts:["Tuesday November 17: joint seminar"]}];
const base:any={evidence:[{source:0,excerpt:0},{source:1,excerpt:0}],deletionProposals:[{eventId:event.id,reason:"Tuesday replaces Thursday",evidence:[{source:1,excerpt:0}]}]};
it("accepts only a cited current recurring instance",()=>{expect(scheduleDeletionProposals(base,sources,[event])).toHaveLength(1);expect(scheduleDeletionProposals(base,sources,[])).toBeUndefined();expect(scheduleDeletionProposals({...base,deletionProposals:[{...base.deletionProposals[0],eventId:"google:series"}]},sources,[event])).toBeUndefined();});
it("rejects unsupported, invented and duplicate citations",()=>{expect(scheduleDeletionProposals({...base,evidence:[{source:0,excerpt:0}]},sources,[event])).toBeUndefined();expect(scheduleDeletionProposals({...base,deletionProposals:[base.deletionProposals[0],base.deletionProposals[0]]},sources,[event])).toBeUndefined();expect(scheduleDeletionProposals(base,[sources[0],{...sources[1],excerpts:["Attachment: Schedule"]}],[event])).toBeUndefined();});
