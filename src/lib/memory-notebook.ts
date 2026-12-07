import type { CanonicalMemoryEntry } from "./types";

export type NotebookGroup = { id: string; title: string; position: number; manual?: boolean };
export type NotebookMember = { entryId: string; groupId: string; revision: number; summary?: string; manual?: boolean };
export type NotebookState = {
  revision: number;
  presentations?: NotebookPresentation[];
  groups: NotebookGroup[];
  members: NotebookMember[];
  processing?: { status: string; error?: string };
  changes?: { id: string; kind: string; reason: string; createdAt: string; undone: boolean }[];
};
export const foundationIds = ["user_profile", "preferences"] as const;
export const emptyNotebook: NotebookState = { revision: 0, groups: [], members: [] };
export function notebookExcerpt(body: string) {
  const plain = body.replace(/[#*_\x60>]/g, "").replace(/\s+/g, " ").trim();
  return plain.length > 220 ? plain.slice(0, 217) + "…" : plain;
}
export function notebookGroups(entries: CanonicalMemoryEntry[], state: NotebookState) {
  const members = new Map(state.members.map(m => [m.entryId, m]));
  const groups: NotebookGroup[] = [
    { id: "user_profile", title: "User profile", position: -2 },
    { id: "preferences", title: "Preferences", position: -1 },
    ...state.groups.filter(g => !foundationIds.includes(g.id as typeof foundationIds[number]) && g.id !== "other")
      .sort((a,b) => a.position - b.position || a.id.localeCompare(b.id)),
    { id: "other", title: "Other context", position: Number.MAX_SAFE_INTEGER },
  ];
  return groups.map(group => ({ ...group, entries: entries.filter(entry => {
    const member = members.get(entry.id);
    const assigned = member && (member.manual || member.revision === (entry.revision ?? 1)) ? member.groupId : undefined;
    const groupId = assigned && groups.some(g => g.id === assigned) ? assigned :
      entry.section === "user_profile" || entry.section === "preferences" ? entry.section : "other";
    return groupId === group.id;
  }).sort((a,b) => a.firstObservedAt.localeCompare(b.firstObservedAt) || a.id.localeCompare(b.id)) }))
    .filter(group => foundationIds.includes(group.id as typeof foundationIds[number]) || group.entries.length);
}
export type NotebookClassification = { groupId: string; groupTitle: string; summary: string };
export function parseNotebookClassification(reply: string, entry: CanonicalMemoryEntry, state: NotebookState): NotebookClassification | null {
  try {
    const p = JSON.parse(reply);
    if (typeof p.groupId !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(p.groupId) ||
      typeof p.groupTitle !== "string" || !p.groupTitle.trim() || p.groupTitle.length > 80 ||
      typeof p.summary !== "string" || p.summary.length > 240 ||
      (p.summary && !entry.bodyMd.includes(p.summary))) return null;
    if (state.groups.some(g => g.id === p.groupId && g.manual)) p.groupTitle = state.groups.find(g => g.id === p.groupId)!.title;
    return p;
  } catch { return null; }
}

/** Display-only, evidence-linked synthesis. Canonical facts never come from this layer. */
export type NotebookClaim = { text: string; evidence: { entryId: string; quote: string }[] };
export type NotebookOverview = { id: string; title: string; sections: { id: string; title: string; claims: NotebookClaim[] }[] };
export type NotebookPresentation = {
  reviewAttempt?: number;
  reviewIssues?: string[];
  generationVersion?: number; key: string; notebookRevision: number; sources: { id: string; revision: number }[];
  groups: NotebookOverview[];
};
export type PresentationBatch = { key: string; entries: CanonicalMemoryEntry[]; groups: ReturnType<typeof notebookGroups> };
/** Fixed foundations and explicit placements are boundaries, never model suggestions. */
export function presentationBatches(entries: CanonicalMemoryEntry[], state: NotebookState): PresentationBatch[] {
  const groups = notebookGroups(entries, state).filter(g => g.entries.length);
  const result: PresentationBatch[] = [];
  let pending: PresentationBatch | undefined;
  function add(group: typeof groups[number], isolated: boolean) {
    if (isolated) pending = undefined;
    for (const entry of group.entries) {
      if (!pending || pending.entries.length >= 12 ||
        pending.entries.reduce((n,e) => n + new TextEncoder().encode(e.bodyMd).length,0) + new TextEncoder().encode(entry.bodyMd).length > 10000) {
        pending = {key: entry.id, entries: [], groups: []}; result.push(pending);
      }
      pending.entries.push(entry);
      const existing = pending.groups.find(g => g.id === group.id);
      if (existing) existing.entries.push(entry);
      else pending.groups.push({...group, entries: [entry]});
    }
    if (isolated) pending = undefined;
  }
  for (const group of groups) add(group, foundationIds.includes(group.id as typeof foundationIds[number]) || !!group.manual ||
    group.entries.some(e => state.members.some(m => m.entryId === e.id && m.manual)));
  return result;
}
export function presentationCurrent(p: NotebookPresentation, batch: PresentationBatch, state: NotebookState) {
  return p.notebookRevision === state.revision && p.sources.length === batch.entries.length &&
    batch.entries.every(e => p.sources.some(s => s.id === e.id && s.revision === (e.revision ?? 1))) && presentationPreservesQualifications(p,batch);
}
/** A tentative primary fact cannot become definite merely through summarization. */
export function uncertainMemoryLead(body:string) {
 return /\b(appears? to|seems? to|may be|might be|possibly|probably|apparently|likely)\b|似乎|可能|疑似|とみられ|ようだ/iu.test(body.slice(0,160));
}
function presentationPreservesQualifications(p:Pick<NotebookPresentation,'groups'>,batch:PresentationBatch) {
 const informalRole=/\b(informal(?:ly)?|unofficial)\b|非正式|非官方|非公式/iu;
 const roles=/\b(advis(?:or|er)|supervisor)\b|导师|導師|指導/iu;
 const claims=p.groups.flatMap(g=>g.sections.flatMap(s=>s.claims));
 for(const entry of batch.entries) {
  const years=[...entry.bodyMd.matchAll(/(\d{4})(?:年度?)?\s*(?:以降|及以后|及以後|or later|onwards?)/giu)].map(m=>m[1]);
  if(years.some(year=>claims.some(c=>c.evidence.some(e=>e.entryId===entry.id)&&c.text.includes(year)&&
   !new RegExp('(?:since|from)\\s*'+year+'|'+year+'[^.!;。]{0,24}(?:or later|and later|onwards?|以降|以后|以後|之后|之後)','iu').test(c.text))))return false;
 }

 if(batch.entries.some(e=>informalRole.test(e.bodyMd)&&roles.test(e.bodyMd)&&!claims.some(c=>c.evidence.some(ref=>ref.entryId===e.id)&&informalRole.test(c.text))))return false;
 const uncertain=new Set(batch.entries.filter(e=>uncertainMemoryLead(e.bodyMd)).map(e=>e.id));
 return p.groups.every(g=>g.sections.every(s=>s.claims.every(c=>!c.evidence.some(e=>uncertain.has(e.entryId)) ||
  /\b(appears?|seems?|may|might|possibly|probably|apparently|likely|unconfirmed|uncertain|tentative|possible)\b|not confirmed|似乎|可能|待确认|未确认|疑似|未確認|とみられ|ようだ/iu.test(c.text))));
}
export function parseNotebookPresentation(reply: string, batch: PresentationBatch, revision: number, stored = false): NotebookPresentation | null {
  try {
    if (new TextEncoder().encode(reply).length > (stored ? 80000 : 12000)) return null;
    const data = JSON.parse(reply);
    if (!Array.isArray(data.groups) || !data.groups.length || data.groups.length > batch.groups.length) return null;
    const seen = new Set<string>(), covered = new Set<string>();
    for (const group of data.groups) {
      const origin = batch.groups.find(g => g.id === group.id);
      if (!origin || seen.has(group.id) || typeof group.title !== 'string' || !group.title.trim() || group.title.length > 80 ||
        !Array.isArray(group.sections) || !group.sections.length || group.sections.length > 16) return null;
      seen.add(group.id);
      if (foundationIds.includes(group.id) || origin.manual) group.title = origin.title;
      const sections = new Set<string>();
      for (const section of group.sections) {
        if (typeof section.id !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(section.id) || sections.has(section.id) ||
          typeof section.title !== 'string' || !section.title.trim() || section.title.length > 60 ||
          !Array.isArray(section.claims) || !section.claims.length || section.claims.length > 8) return null;
        sections.add(section.id);
        for (const claim of section.claims) {
          // This is a source-reference contract, not repair of model quotations.
          // Never replace or accept an invalid free-form quote through this path.
          if (Array.isArray(claim.sourceEntryIds)) {
            if (claim.evidence !== undefined || !claim.sourceEntryIds.length || claim.sourceEntryIds.length > 12 ||
              new Set(claim.sourceEntryIds).size !== claim.sourceEntryIds.length ||
              claim.sourceEntryIds.some((id:unknown)=>typeof id !== 'string' || !batch.entries.some(e=>e.id===id))) return null;
            claim.evidence=claim.sourceEntryIds.map((id:string)=>({entryId:id,quote:batch.entries.find(e=>e.id===id)!.bodyMd}));
            delete claim.sourceEntryIds;
          }
          if (typeof claim.text !== 'string' || !claim.text.trim() || claim.text.length > 420 ||
            !Array.isArray(claim.evidence) || !claim.evidence.length || claim.evidence.length > 12) return null;
          for (const source of claim.evidence) {
            const entry = batch.entries.find(e => e.id === source.entryId);
            if (!entry || typeof source.quote !== 'string' || !source.quote.trim() || (source.quote.trim().length < 8 && source.quote !== entry.bodyMd) || !entry.bodyMd.includes(source.quote)) return null;
            covered.add(entry.id);
          }
        }
      }
    }
    if (batch.entries.some(e => !covered.has(e.id))) return null;
    const result={generationVersion:2,key:batch.key,notebookRevision:revision,sources:batch.entries.map(e=>({id:e.id,revision:e.revision??1})),groups:data.groups};
    return new TextEncoder().encode(JSON.stringify(result)).length <= 80000 && presentationPreservesQualifications(result,batch) ? result : null;
  } catch { return null; }
}

export type NotebookReadingGroup = ReturnType<typeof notebookGroups>[number] & { sections?: NotebookOverview['sections'] };
export function notebookReadingGroups(entries:CanonicalMemoryEntry[],state:NotebookState):NotebookReadingGroup[] {
 const fallback=notebookGroups(entries,state);
 const result:NotebookReadingGroup[]=[];
 const used=new Set<string>();
 for(const batch of presentationBatches(entries,state)) {
  const p=state.presentations?.find(p=>p.key===batch.key && presentationCurrent(p,batch,state));
  if(!p)continue;
  for(const group of p.groups) {
   const ids=new Set(group.sections.flatMap(s=>s.claims.flatMap(c=>c.evidence.map(e=>e.entryId))));
   const selected=batch.entries.filter(e=>ids.has(e.id) && !used.has(e.id));
   selected.forEach(e=>used.add(e.id));
   if(selected.length)result.push({id:group.id,title:group.title,position:Math.min(...selected.map(e=>fallback.findIndex(g=>g.entries.some(source=>source.id===e.id)))),entries:selected,sections:group.sections});
  }
 }
 for(const group of fallback) {
  const remaining=group.entries.filter(e=>!used.has(e.id));
  if(remaining.length || (!group.entries.length && foundationIds.includes(group.id as typeof foundationIds[number])))result.push({...group,position:fallback.findIndex(g=>g.id===group.id),entries:remaining});
 }
 const merged:NotebookReadingGroup[]=[];
 for(const group of result){
  const previous=merged.find(g=>g.id===group.id);
  if(!previous){merged.push({...group,entries:[...group.entries],sections:group.sections?[...group.sections]:undefined});continue;}
  previous.entries.push(...group.entries);
  previous.position=Math.min(previous.position,group.position);
  if(!group.sections && previous.sections) previous.sections.push(...group.entries.map(e=>({id:"entry-"+e.id,title:e.topicTitle||notebookExcerpt(e.bodyMd).slice(0,40),claims:[{text:notebookExcerpt(e.bodyMd),evidence:[{entryId:e.id,quote:e.bodyMd}]}]})));
  if(group.sections){
   const sections=previous.sections??[];
   previous.sections=[...sections,...group.sections.map(section=>({...section,id:sections.some(s=>s.id===section.id)?section.id+'-'+group.entries[0].id:section.id}))];
  }
 }
 return merged.sort((a,b)=>a.position-b.position || a.id.localeCompare(b.id));
}
