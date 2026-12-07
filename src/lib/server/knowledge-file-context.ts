import { createSupabaseAdmin } from "./supabase-admin";

type Passage = { location: string; text: string };

export async function searchKnowledgeFilePassages(userId: string, query: string, db = createSupabaseAdmin()) {
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])];
  const career = /\bcv\b|résumé|resume|vacanc|opening|career|hiring|job|公募|求人|履歴書|简历/i.test(query);
  const ranked: {id: string; title: string; text: string; score: number}[] = [];
  {
    const { data, error } = await db.rpc("om_find_knowledge_files", {p_user:userId,p_terms:terms.slice(0,24),p_career:career});
    if (error) throw new Error("Knowledge files could not be searched");
    for (const file of data ?? []) {
      const title = String(file.title).toLowerCase();
      const titleScore = terms.filter(word => title.includes(word)).length * 3
        + (career && /\bcv\b|curriculum.vitae|résumé|resume|履歴書|简历/i.test(title) ? 5 : 0);
      const sections = (file.sections as Passage[]).map((p, index) => ({...p, index,
        score: titleScore + terms.filter(word => p.text.toLowerCase().includes(word)).length
      })).filter(p => p.score > 0).sort((a,b) => b.score - a.score || a.index - b.index).slice(0, 8);
      if (sections.length) ranked.push({ id: file.id, title: file.title, score: sections[0].score,
        text: sections.map(p => p.location + ": " + p.text.slice(0, 1000)).join("\n").slice(0, 3500) });
    }
    ranked.sort((a,b) => b.score - a.score);
    ranked.splice(6);

  }
  return ranked.map(({id,title,text}) => ({id,title,text}));
}
