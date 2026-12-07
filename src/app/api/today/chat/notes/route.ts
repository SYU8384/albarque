import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { extractReviewAttachment } from "@/lib/server/sent-review-attachments";
export const runtime = "nodejs";
export const maxDuration = 60;
const types: Record<string, string> = { txt: "text/plain", md: "text/plain", pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
export const POST = withRouteAuth(async (_user, request) => {
  if (Number(request.headers.get("content-length")) > 4 * 1024 * 1024 + 65536) return NextResponse.json({ error: "Use a file smaller than 4 MB." }, { status: 413 });
  const form = await request.formData().catch(() => null), file = form?.get("file");
  if (!file || typeof file === "string" || !file.size || file.size > 4 * 1024 * 1024 || file.name.length > 240) return NextResponse.json({ error: "Use nonempty notes smaller than 4 MB." }, { status: 400 });
  const type = types[file.name.split(".").at(-1)?.toLowerCase() ?? ""];
  if (!type) return NextResponse.json({ error: "Use TXT, Markdown, PDF or DOCX notes." }, { status: 400 });
  const extracted = await extractReviewAttachment(Buffer.from(await file.arrayBuffer()), type);
  if (extracted.status !== "read" || extracted.truncated) return NextResponse.json({ error: "Paste the text or use a shorter document." }, { status: 422 });
  const text = extracted.sections.map(section => section.location + "\n" + section.text).join("\n\n");
  if (text.length > 22000) return NextResponse.json({ error: "Use shorter notes." }, { status: 422 });
  return NextResponse.json({ filename: file.name, text }, { headers: { "Cache-Control": "no-store" } });
}, { fallback: { message: "Notes could not be read. Paste their text instead." } });
