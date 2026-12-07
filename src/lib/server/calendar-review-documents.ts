import { CALENDAR_INTAKE_IMAGE_BYTES } from "@/lib/calendar-intake";
import { calendarAttachmentTypes } from "@/lib/calendar-intake-attachments";
import type { CalendarIntakeRequest } from "@/lib/calendar-intake";
import { extractReviewAttachment } from "./sent-review-attachments";

type Document = NonNullable<CalendarIntakeRequest["documents"]>[number];

export function validateCalendarDocument(value: unknown): Document {
  if (!value || typeof value !== "object") throw new Error("Invalid attachment.");
  const file = value as Record<string, unknown>;
  if (typeof file.name !== "string" || !file.name.trim() || file.name.length > 200 ||
    typeof file.contentType !== "string" || !Object.values<string>(calendarAttachmentTypes).includes(file.contentType) ||
    typeof file.dataUrl !== "string") throw new Error("Unsupported attachment.");
  const [header, encoded, extra] = file.dataUrl.split(",");
  if (extra !== undefined || header !== "data:" + file.contentType + ";base64" || !encoded ||
    encoded.length > Math.ceil(CALENDAR_INTAKE_IMAGE_BYTES / 3) * 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error("Invalid attachment.");
  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length || bytes.length > CALENDAR_INTAKE_IMAGE_BYTES) throw new Error("Attachment too large.");
  if (file.contentType === "application/pdf" && bytes.toString("ascii", 0, 5) !== "%PDF-") throw new Error("Invalid PDF.");
  if (file.contentType.includes("openxmlformats") && (bytes.length < 2 || bytes.readUInt16LE(0) !== 0x4b50)) throw new Error("Invalid Office document.");
  if (file.contentType.startsWith("text/")) {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\0")) throw new Error("Invalid text document.");
  }
  return { name: file.name, contentType: file.contentType, dataUrl: file.dataUrl };
}

export async function readCalendarDocuments(documents: Document[]) {
  const evidence = [];
  for (const file of documents) {
    const bytes = Buffer.from(file.dataUrl.split(",")[1], "base64");
    const extracted = await extractReviewAttachment(bytes, file.contentType);
    const fullText = extracted.sections.map(section => section.location + "\n" + section.text).join("\n\n");
    evidence.push({
      name: file.name, status: extracted.status,
      truncated: Boolean(extracted.truncated || fullText.length > 6000), text: fullText.slice(0, 6000),
    });
  }
  return evidence;
}
