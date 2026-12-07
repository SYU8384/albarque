import { NextRequest, NextResponse } from "next/server";
import { personalMemorySections } from "@/lib/single-agents";
import type {
  CanonicalMemorySection,
  CanonicalMemoryStatus,
} from "@/lib/types";
import { updateCanonicalMemoryEntry } from "@/lib/server/canonical-memory";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const PATCH = withRouteAuth(async (user, request: NextRequest,
  context: { params: Promise<{ id: string }> },) => {
  const { id } = await context.params;
  const payload = await request.json();
  const entry = await updateCanonicalMemoryEntry(user.id, id, {
    ...(typeof payload.bodyMd === "string" ? { bodyMd: payload.bodyMd } : {}),
    ...(typeof payload.topicTitle === "string"
      ? { topicTitle: payload.topicTitle }
      : {}),
    ...(isMemorySection(payload.section) ? { section: payload.section } : {}),
    ...(isMemoryStatus(payload.status) ? { status: payload.status } : {}),
    ...(Number.isInteger(payload.expectedRevision) ? { expectedRevision: payload.expectedRevision } : {}),
  });
  return NextResponse.json({ entry });
}, { mappers: [(error) => error instanceof Error && error.message.includes("MEMORY_STALE_REVIEW") ? 409 : error instanceof Error && error.message.includes("MEMORY_CONFLICT_REQUIRES_ANSWER") ? 400 : undefined] });

function isMemorySection(value: unknown): value is CanonicalMemorySection {
  return (
    typeof value === "string" &&
    personalMemorySections.some((section) => section.section === value)
  );
}

function isMemoryStatus(value: unknown): value is CanonicalMemoryStatus {
  return (
    value === "active" ||
    value === "suggested" ||
    value === "archived" ||
    value === "deleted"
  );
}
