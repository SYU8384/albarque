import { describe, expect, it } from "vitest";
import { editProactiveMutation, proactiveActionKind, zonedDateTimeInput, zonedDateTimeISO } from "./proactive-actions";
import { contactEmails, normalizeContactEmail } from "./contact-emails";
import type { ProposedWorkspaceMutation } from "./types";
const event:ProposedWorkspaceMutation={id:"meeting",kind:"create_calendar_item",calendarItem:{title:"Research meeting",kind:"call",startsAt:"2026-10-14T21:00:00+09:00"}};
describe("Updates action contract",()=>{
 it.each([["create_calendar_item","calendar"],["update_task","task"],["create_plan","project"],["update_contact","contact"],["create_affiliation","affiliation"],["create_opportunity","opportunity"],["create_note","knowledge"]])("maps %s to %s",(kind,wanted)=>expect(proactiveActionKind(kind)).toBe(wanted));
 it.each(["create_folder","update_session","send_email","run_command","delete_task","execute_plan","constructor"])("never offers unsupported %s",kind=>expect(proactiveActionKind(kind)).toBeUndefined());
 it("cannot disguise a canonical memory write by renaming its proposal",()=>expect(()=>editProactiveMutation({id:"note",kind:"create_note",title:"AGENTS.md",bodyMd:"Unsafe memory write",folderPath:"Agent",noteType:"index"},{title:"Research"})).toThrow("dedicated Knowledge"));
 it("requires an explicit meeting end, without inventing duration",()=>{expect(()=>editProactiveMutation(event,{})).toThrow("end time");expect(()=>editProactiveMutation(event,{endsAt:"2026-10-14T20:00:00+09:00"})).toThrow("end time");expect(editProactiveMutation(event,{endsAt:"2026-10-14T22:00:00+09:00"})).toMatchObject({calendarItem:{endsAt:"2026-10-14T22:00:00+09:00"}});});
 it("does not require a meeting duration for an all-day deadline",()=>expect(editProactiveMutation({...event,calendarItem:{...event.calendarItem,allDay:true}},{})).toBeTruthy());
 it("rejects ownership, object ids and unsupported payload edits",()=>{expect(()=>editProactiveMutation(event,{user_id:"other"})).toThrow("Invalid action fields");expect(()=>editProactiveMutation(event,{externalEventId:"another-user"})).toThrow("Invalid action fields");});
 it("keeps a date-only task deadline free of an invented time",()=>{const task:ProposedWorkspaceMutation={id:"task",kind:"create_task",task:{title:"Check the research tables",status:"open",priority:"high",owner:"user",blockedReason:""}};expect(editProactiveMutation(task,{dueAt:"2026-10-20"})).toMatchObject({task:{deadlineDate:"2026-10-20",deadlineAt:undefined,dueAt:undefined}});});
 it("does not allow a reference note to replace manager memory",()=>expect(()=>editProactiveMutation({id:"note",kind:"create_note",title:"Research instructions",bodyMd:"Reference",folderPath:"Knowledge",noteType:"research"},{title:"AGENTS.md"})).toThrow("dedicated Knowledge"));
 it("uses the workspace timezone for review inputs",()=>{expect(zonedDateTimeInput(event.calendarItem.startsAt,"Asia/Tokyo")).toBe("2026-10-14T21:00");expect(zonedDateTimeISO("2026-10-14T22:00","Asia/Tokyo")).toBe("2026-10-14T13:00:00.000Z");expect(zonedDateTimeISO("2026-07-01T09:00","America/New_York")).toBe("2026-07-01T13:00:00.000Z");});
 it("rejects nonexistent local times instead of changing the hour silently",()=>expect(()=>zonedDateTimeISO("2026-03-08T02:30","America/New_York")).toThrow("not valid"));
});
describe("multiple contact addresses",()=>{
 it("normalizes and deduplicates primary and alternate addresses",()=>expect(contactEmails({email:"Prof@Example.org",primaryEmailNormalized:"prof@example.org",identities:[{type:"email",value:"second@example.org"},{type:"email",value:"SECOND@example.org"},{type:"domain",value:"example.org"}]})).toEqual(["prof@example.org","second@example.org"]));
 it("validates manual email input",()=>{expect(normalizeContactEmail("  Prof@Example.org ")).toBe("prof@example.org");expect(()=>normalizeContactEmail("Professor <prof@example.org>")).toThrow("valid email");});
});
