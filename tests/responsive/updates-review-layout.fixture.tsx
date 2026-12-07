// @ts-nocheck -- disposable browser fixture data and window test probes.
import React from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";
import {ApprovalInbox} from "../../src/components/manager-workspace/ApprovalInbox";import en from "../../messages/en.json";
let resolved=false;
const id="10000000-0000-4000-8000-000000000001",other="10000000-0000-4000-8000-000000000002";
const packet=()=>({id,title:"Temporary same-event review",status:"pending",reason:"Temporary test",summary:"",source:{type:"manual"},createdAt:"2026-11-09T01:00:00Z",dependencies:[],knowledgeSuggestions:[],canApproveSelected:true,updatedAt:resolved?"2026-11-09T02:00:00Z":"2026-11-09T01:00:00Z",proposalRevision:resolved?2:1,sources:[],evidence:[],mutations:[{id:"event",kind:"create_calendar_item",calendarItem:{title:"Temporary same-event review",kind:"call",startsAt:"2026-11-10T09:00:00+09:00",endsAt:"2026-11-10T09:05:00+09:00",location:"QA only"}}],selectedMutationIds:["event"],duplicateGroup:resolved?undefined:{id:"10000000-0000-4000-8000-000000000003",version:1,state:"unresolved",leaderId:id,explanation:"Same event?",members:[{id,title:"Notice one",status:"pending",updatedAt:"2026-11-09T01:00:00Z"},{id:other,title:"Notice two",status:"pending",updatedAt:"2026-11-09T01:00:00Z"}]}});
window.fetch=async(url,init)=>{
 const u=String(url);
 if(u.includes("suggestion-groups")&&init?.method==="POST"){resolved=true;return Response.json({proposalId:id});}
 if(u.includes("/api/proposals/")&&init?.method==="PATCH"){window.approved=JSON.parse(init.body);return Response.json({proposal:{...packet(),status:"approved"}});}
 if(u.includes("/proposal/"))return Response.json({item:{id,kind:"proposal",title:"Temporary same-event review",view:"suggested",status:"pending"},proposal:packet()});
 return Response.json({workspace:{proposalBatches:[]}});
};
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale="en" messages={en}><div className="om-update-conversation" style={{height:"90vh",maxWidth:760,margin:"auto"}}><div className="om-update-conversation-content"><div className="om-update-conversation-log"><article><p>Temporary update</p><div className="om-update-suggestions"><button>Hide update from Today</button><ApprovalInbox destination="calendar" reviewOnly followLinks={false} panelOpen proposalId={id}/></div></article></div><textarea aria-label="Unsent question" defaultValue="Keep this draft"/></div></div></NextIntlClientProvider>);