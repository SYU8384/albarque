import { NextRequest, NextResponse } from "next/server";
import { personalMemorySections } from "@/lib/single-agents";
import type { CanonicalMemorySection } from "@/lib/types";
import { createCanonicalMemoryEntry } from "@/lib/server/canonical-memory";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest) => {
  const payload = await request.json();
  const section = normalizeSection(payload.section);
  const bodyMd = typeof payload.bodyMd === "string" ? payload.bodyMd.trim() : "";
  if (!section || !bodyMd) {
    return NextResponse.json({ error: "A section and memory item are required." }, { status: 400 });
  }

  const entry = await createCanonicalMemoryEntry(user.id, {
    section,
    bodyMd,
    status: "active",
    confidence: "high",
    sensitivity: "normal",
    sourceType: "manual",
    sourceLabel: "Added by you",
    reason: "User added a detail to saved memory.",
    createdBy: "user"
  });

  return NextResponse.json({ entry }, { status: 201 });
});

function normalizeSection(value: unknown): CanonicalMemorySection | null {
  return typeof value === "string" && personalMemorySections.some((section) => section.section === value)
    ? value as CanonicalMemorySection
    : null;
}
