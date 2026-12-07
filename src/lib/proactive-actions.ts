import type { ProactiveDraftJob } from "./proactive-draft-jobs";
import type { ProposedWorkspaceMutation, WorkspaceObjectSourceRef } from "./types";
export type ProactiveActionKind = "calendar" | "task" | "project" | "contact" | "affiliation" | "opportunity" | "knowledge" | "reply";
export type ProactiveAction = { id: string; kind: ProactiveActionKind; title: string; state: "review" | "saved" | "draft"; operation?: "create" | "update"; packetId?: string; mutationId?:string; draftId?: string; sourceChanged?: boolean; latestMessageId?: string; draftJob?: ProactiveDraftJob; object?: Pick<WorkspaceObjectSourceRef, "objectType" | "objectId"> };
export type ProactiveActionState = { sourceChanged?: boolean; latestMessageId?: string; status: "pending" | "running" | "succeeded" | "dead_lettered"; actions: ProactiveAction[]; waitingForModel?:boolean };
export function proactiveActionKind(kind: string): ProactiveActionKind | undefined {
  const allowed:Record<string,ProactiveActionKind>={create_calendar_item:"calendar",update_calendar_item:"calendar",calendar_item:"calendar",create_task:"task",update_task:"task",task:"task",create_plan:"project",update_plan:"project",project:"project",create_contact:"contact",update_contact:"contact",relationship:"contact",create_affiliation:"affiliation",update_affiliation:"affiliation",create_opportunity:"opportunity",update_opportunity:"opportunity",opportunity:"opportunity",create_note:"knowledge",update_note:"knowledge",note:"knowledge",knowledge:"knowledge"};
  return Object.hasOwn(allowed,kind)?allowed[kind]:undefined;
}
export function proactiveMutationData(mutation: ProposedWorkspaceMutation): Record<string, unknown> {
  switch (mutation.kind) {
    case "create_calendar_item": return { ...mutation.calendarItem };
    case "create_task": return { ...mutation.task };
    case "create_plan": return { ...mutation.plan };
    case "create_contact": return { ...mutation.contact };
    case "create_affiliation": return { ...mutation.affiliation };
    case "create_opportunity": return { ...mutation.opportunity };
    case "create_note": return { title: mutation.title, bodyMd: mutation.bodyMd, folderPath: mutation.folderPath, noteType: mutation.noteType };
    case "update_calendar_item": case "update_task": case "update_plan": case "update_contact": case "update_affiliation": case "update_opportunity": case "update_note": return { ...mutation.patch };
    default: return {};
  }
}
/** Only user-editable content, never ownership, ids or inferred relationships. */
export function editProactiveMutation(mutation: ProposedWorkspaceMutation, fields: Record<string, unknown>): ProposedWorkspaceMutation {
  const kind = proactiveActionKind(mutation.kind);
  if (!kind) throw new Error("Unsupported action.");
  const allowed = new Set(["title", ...(kind === "contact" ? ["label", "notes"] : []), ...(kind === "calendar" ? ["startsAt", "endsAt", "location", "notes"] : []), ...(kind === "task" ? ["dueAt", "projectId", "contactId"] : []), ...(kind === "project" ? ["summary", "outcome"] : []), ...(kind === "knowledge" ? ["bodyMd"] : []), ...(kind === "opportunity" ? ["summary", "notes"] : []), ...(kind === "affiliation" ? ["title", "department"] : [])]);
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!allowed.has(key) || typeof value !== "string" || value.length > (key === "bodyMd" ? 20000 : 4000)) throw new Error("Invalid action fields.");
    patch[key] = value.trim();
  }
  const data = { ...proactiveMutationData(mutation), ...patch };
  if(kind==="knowledge"&&/^(?:AGENTS|SOUL|IDENTITY|USER|TOOLS|MEMORY|HEARTBEAT|BOOTSTRAP)\.md$/i.test(String(proactiveMutationData(mutation).title)))throw new Error("Manager memory changes must use the dedicated Knowledge approval flow.");
  if ((kind === "contact" ? !String(data.label ?? "").trim() : !String(data.title ?? "").trim())) throw new Error("A title is required.");
  for (const key of ["startsAt", "endsAt", "dueAt"]) if (data[key] && !Number.isFinite(Date.parse(String(data[key])))) throw new Error("Invalid date.");
  if (kind === "calendar" && !data.allDay && (!data.startsAt || !data.endsAt || Date.parse(String(data.endsAt)) <= Date.parse(String(data.startsAt)))) throw new Error("Choose an end time after the start time.");
  if (patch.dueAt !== undefined && kind === "task") { const dateOnly=/^\d{4}-\d{2}-\d{2}$/.test(String(patch.dueAt));data.deadlineAt = dateOnly?undefined:patch.dueAt || undefined; data.deadlineDate = dateOnly?patch.dueAt:undefined;data.dueAt=dateOnly?undefined:patch.dueAt||undefined; }
  if(patch.projectId === "")data.projectId=undefined;
  if(patch.contactId === "")data.contactId=undefined;
  if(kind==="knowledge"&&/^(?:AGENTS|SOUL|IDENTITY|USER|TOOLS|MEMORY|HEARTBEAT|BOOTSTRAP)\.md$/i.test(String(data.title)))throw new Error("Manager memory changes must use the dedicated Knowledge approval flow.");
  switch (mutation.kind) {
    case "create_calendar_item": return { ...mutation, calendarItem: data as typeof mutation.calendarItem };
    case "create_task": return { ...mutation, task: data as typeof mutation.task };
    case "create_plan": return { ...mutation, plan: data as typeof mutation.plan };
    case "create_contact": return { ...mutation, contact: data as typeof mutation.contact };
    case "create_affiliation": return { ...mutation, affiliation: data as typeof mutation.affiliation };
    case "create_opportunity": return { ...mutation, opportunity: data as typeof mutation.opportunity };
    case "create_note": return { ...mutation, title: String(data.title), bodyMd: String(data.bodyMd ?? "") };
    case "update_calendar_item": case "update_task": case "update_plan": case "update_contact": case "update_affiliation": case "update_opportunity": case "update_note": return { ...mutation, patch: data } as ProposedWorkspaceMutation;
    default: throw new Error("Unsupported action.");
  }
}

export function zonedDateTimeInput(value: string, timeZone: string): string {
 if(!value||!Number.isFinite(Date.parse(value)))return "";
 const parts=new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date(value));
 const get=(type:string)=>parts.find(p=>p.type===type)?.value;
 return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}
export function zonedDateTimeISO(value: string,timeZone:string):string {
 if(!value)return "";
 const wanted=Date.parse(value+"Z");if(!Number.isFinite(wanted))throw new Error("Invalid date.");
 let candidate=wanted;
 for(let i=0;i<3;i++){const shown=Date.parse(zonedDateTimeInput(new Date(candidate).toISOString(),timeZone)+"Z");candidate+=wanted-shown;}
 const iso=new Date(candidate).toISOString();if(zonedDateTimeInput(iso,timeZone)!==value)throw new Error("This local time is not valid in the selected timezone.");return iso;
}
