import { NextRequest, NextResponse } from "next/server";
import { createProductFeedback, productFeedbackErrorStatus } from "@/lib/server/product-feedback";
import { statusErrorMapper, withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest) => {
  const formData = await request.formData();
  const rawContext = formData.get("clientContext");
  const clientContext = parseClientContext(rawContext, request.headers.get("user-agent"));
  const files = formData.getAll("images").filter(isUploadedFile);
  const attachments = await Promise.all(files.map(async (file) => ({
    filename: file.name,
    contentType: file.type,
    bytes: Buffer.from(await file.arrayBuffer()),
  })));
  const created = await createProductFeedback(user.id, {
    category: formData.get("category"),
    message: formData.get("message"),
    attachments,
    clientContext,
  });
  return NextResponse.json(created, { status: 201 });
}, { bearer: true, mappers: [statusErrorMapper(productFeedbackErrorStatus, { fallbackStatus: 500, message: (error) => error instanceof Error ? error.message : "Could not send feedback." })] });

function isUploadedFile(value: FormDataEntryValue): value is File {
  return typeof value === "object" && value !== null && "arrayBuffer" in value && "name" in value && "type" in value;
}

function parseClientContext(value: FormDataEntryValue | null, userAgent: string | null) {
  let parsed: Record<string, unknown> = {};
  if (typeof value === "string") {
    try {
      const candidate = JSON.parse(value) as unknown;
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) parsed = candidate as Record<string, unknown>;
    } catch {}
  }
  return { ...parsed, ...(userAgent ? { userAgent } : {}) };
}
