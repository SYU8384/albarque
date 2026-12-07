import { recurringSourceHas, type RecurringTaskMatch, type RecurringTaskRun, type RecurringTaskSource } from "@/lib/recurring-tasks";
import { createSupabaseAdmin } from "./supabase-admin";
import { decryptForUser } from "./user-data-keys";

type DB = ReturnType<typeof createSupabaseAdmin>;
const emailHref = /^\/inbox\?message=[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const knowledgeHref = /^\/knowledge\?view=(?:files&file|notes&note|memory&memoryEntry)=[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

function matchesSource(url: string, source: RecurringTaskSource, references: string[]) {
  if (references.some(id => url === "/knowledge?view=files&file=" + id)) return true;
  return (recurringSourceHas(source, "email") && emailHref.test(url)) ||
    (recurringSourceHas(source, "knowledge") && knowledgeHref.test(url)) ||
    (recurringSourceHas(source, "web") && /^https?:\/\//i.test(url));
}

export async function readRecurringPrivateSnapshot(owner: string, source: RecurringTaskSource, ciphertext: string, db: DB, references: string[] = []) {
  if ((source === "web" && !references.length) || !ciphertext.startsWith("om_enc:v1:")) throw new Error("RUN_READ_FAILED");
  const saved = JSON.parse(await decryptForUser(owner, ciphertext, db));
  if (typeof saved?.report !== "string" || !Array.isArray(saved.matches) ||
      !saved.matches.every((match: Record<string, unknown>) => typeof match?.url === "string" &&
        matchesSource(match.url, source, references) && typeof match.title === "string" && typeof match.snippet === "string")) {
    throw new Error("RUN_READ_FAILED");
  }
  return { report: saved.report as string, matches: saved.matches as RecurringTaskMatch[] };
}

export async function readRecurringRunEvidence(owner: string, row: RecurringTaskRun & { report_ciphertext?: string | null; reference_file_ids?: string[] }, db: DB): Promise<RecurringTaskRun> {
  const { id, created_at, outcome, source } = row;
  const result = { id, created_at, outcome, ...(source ? { source } : {}), matches: row.matches ?? [] };
  if (!row.report_ciphertext) return result;
  if (!source) throw new Error("RUN_READ_FAILED");
  return { ...result, ...await readRecurringPrivateSnapshot(owner, source, row.report_ciphertext, db, row.reference_file_ids) };
}
