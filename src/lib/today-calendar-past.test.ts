import {expect,it} from "vitest";
import {todayCalendarConflictKeys} from "./today-activity";
import type {ChatMessage} from "./types";
it("keeps a dated past deletion proposal available for review",()=>{
 const message:ChatMessage={id:"finding",role:"assistant",body:"",updateFinding:{id:"finding",summary:"",significance:"",nextStep:"",urgent:false,sources:[],calendarReview:{key:"review",hasDeletionProposals:true,occurrences:[{id:"instance",title:"Seminar",startsAt:"2026-10-01T01:00:00Z"}]}}};
 expect(todayCalendarConflictKeys(message,new Date("2026-11-18T00:00:00Z"))).toEqual(["calendar-review:review"]);
 message.updateFinding!.calendarReview!.hasDeletionProposals=false;expect(todayCalendarConflictKeys(message,new Date("2026-11-18T00:00:00Z"))).toEqual([]);
});
