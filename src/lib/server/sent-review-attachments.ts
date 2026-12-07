import { OfficeXmlTooLarge, readOfficeXml } from "@/lib/bounded-office-xml";
import { createHash } from "node:crypto";
import { stripEmailHtml } from "@/lib/email-card-preview";
import { createSupabaseAdmin } from "./supabase-admin";

export type ReviewAttachment = { attachmentId: string; messageId: string; filename: string; sha256?: string; sections: Array<{ location: string; text: string }>; status: "read" | "unavailable" | "unsupported" | "too_large" | "unreadable"; truncated?: boolean };
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_TEXT = 24000;

/** Read bytes, never execute macros, formulas, links or embedded instructions. */
export async function extractReviewAttachment(bytes: Buffer, contentType: string): Promise<Pick<ReviewAttachment, "sections" | "status" | "truncated">> {
  if (bytes.length > MAX_BYTES) return { sections: [], status: "too_large" };
  const mime = contentType.split(";")[0].trim().toLowerCase();
  let sections: ReviewAttachment["sections"] = [];
  let truncated = false;
  try {
    if (mime.includes("openxmlformats")) {
      // Check central-directory expansion before loading Office ZIPs.
      let expanded = 0, entries = 0;
      for (let i = 0; i + 46 <= bytes.length; i++) {
        if (bytes.readUInt32LE(i) !== 0x02014b50) continue;
        expanded += bytes.readUInt32LE(i + 24); entries++;
        i += 45 + bytes.readUInt16LE(i + 28) + bytes.readUInt16LE(i + 30) + bytes.readUInt16LE(i + 32);
      }
      if (!entries || entries > 1000 || expanded > 24 * 1024 * 1024) return { sections: [], status: "too_large" };
    }
    if (mime === "application/pdf") {
      const { getDocumentProxy } = await import("unpdf");
      const pdfOptions = { isEvalSupported: false, useSystemFonts: true };
      const pdf = await getDocumentProxy(new Uint8Array(bytes), pdfOptions);
      try {
        truncated = pdf.numPages > 40;
        for (let p = 1; p <= Math.min(pdf.numPages, 40); p++) {
          const page = await pdf.getPage(p);
          const content = await page.getTextContent();
          const text = content.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("").trim();
          if (text) sections.push({ location: `Page ${p}`, text });
          for (const annotation of await page.getAnnotations()) {
            if (annotation.subtype !== "Widget" || !annotation.fieldName) continue;
            const value = annotation.fieldValue;
            if (typeof value === "string" && value.trim()) sections.push({ location: `Page ${p}, ${annotation.fieldName}`, text: value });
          }
          if (sections.reduce((n, s) => n + s.text.length, 0) >= MAX_TEXT) { truncated = p < pdf.numPages; break; }
        }
      } finally { await pdf.loadingTask.destroy(); }
    } else if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
      const { default: JSZip } = await import("jszip");
      const { XMLParser } = await import("fast-xml-parser");
      const zip = await JSZip.loadAsync(bytes);
      const xml = await readOfficeXml(zip.file("word/document.xml"));
      if (!xml) return { sections: [], status: "unreadable" };
      const parser = new XMLParser({ preserveOrder: true, processEntities: false, trimValues: false, parseTagValue: false });
      const textOf = (value: unknown): string => {
        if (Array.isArray(value)) return value.map(textOf).join("");
        if (value && typeof value === "object") return Object.entries(value).map(([key, v]) => key === "w:del" || key === "w:delText" || key === "w:instrText" ? "" : key === "#text" ? String(v) : key === "w:tab" ? "\t" : key === "w:br" ? "\n" : textOf(v)).join("");
        return "";
      };
      sections = [...xml.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)].map((match, i) => ({ location: `Paragraph ${i + 1}`, text: textOf(parser.parse(match[0])).replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').trim() })).filter(s => s.text);
    } else if (mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") {
      const { default: ExcelJS } = await import("exceljs");
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);
      let count = 0;
      for (const sheet of workbook.worksheets) {
        sheet.eachRow(row => {
          const cells: Array<{address: string; text: string}> = [];
          row.eachCell(cell => {
            if (cell.value === null || cell.value === undefined || (cell.isMerged && cell.master.address !== cell.address)) return;
            if (++count > 10000) { truncated = true; return; }
            const text = cell.value instanceof Date ? cell.value.toISOString().slice(0, 10) : cell.text;
            if (text.trim()) cells.push({address: cell.address, text});
          });
          if (cells.length) sections.push({location: `${sheet.name}!${cells[0].address}:${cells.at(-1)!.address}`, text: cells.map(c => c.text).join("\n")});
        });
      }
    } else if (/^text\//.test(mime) || ["application/json", "application/xml"].includes(mime)) {
      const text = bytes.toString("utf8");
      sections = [{ location: "Text", text: mime === "text/html" ? stripEmailHtml(text) : text }];
    } else return { sections: [], status: "unsupported" };
    let left = MAX_TEXT;
    sections = sections.flatMap(s => {
      if (left <= 0) { truncated = true; return []; }
      const text = s.text.slice(0, left); left -= text.length;
      if (text.length < s.text.length) truncated = true;
      return text.trim() ? [{ ...s, text }] : [];
    });
    return { sections, status: sections.length ? "read" : "unreadable", truncated };
  } catch (error) { return { sections: [], status: error instanceof OfficeXmlTooLarge ? "too_large" : "unreadable" }; }
}

export async function loadReviewAttachments(userId: string, messageId: string, db = createSupabaseAdmin()): Promise<ReviewAttachment[]> {
  const { data, error } = await db.from("email_attachments").select("id,message_id,filename,content_type,size_bytes,storage_bucket,storage_path,content_sha256,disposition,content_id").eq("user_id", userId).eq("message_id", messageId).order("id").limit(9);
  if (error) throw new Error(error.message);
  const docs: ReviewAttachment[] = [];
  for (const row of data ?? []) {
    if (row.disposition === "inline" && row.content_id) continue;
    const base = { attachmentId: String(row.id), messageId, filename: String(row.filename) };
    if (docs.length >= 8 || Number(row.size_bytes) > MAX_BYTES) { docs.push({ ...base, sections: [], status: "too_large" }); continue; }
    if (!row.storage_path) { docs.push({ ...base, sections: [], status: "unavailable" }); continue; }
    if (row.storage_bucket !== "email-attachments" || !String(row.storage_path).startsWith(`${userId}/`)) throw new Error("SENT_REVIEW_ATTACHMENT_OWNER_MISMATCH");
    const result = await db.storage.from(String(row.storage_bucket)).download(String(row.storage_path));
    if (result.error || !result.data) throw new Error("SENT_REVIEW_ATTACHMENT_DOWNLOAD_FAILED");
    if (result.data.size > MAX_BYTES) { docs.push({ ...base, sections: [], status: "too_large" }); continue; }
    const bytes = Buffer.from(await result.data.arrayBuffer());
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (row.content_sha256 && row.content_sha256 !== sha256) throw new Error("SENT_REVIEW_ATTACHMENT_CHANGED");
    docs.push({ ...base, sha256, ...await extractReviewAttachment(bytes, String(row.content_type)) });
  }
  return docs;
}
