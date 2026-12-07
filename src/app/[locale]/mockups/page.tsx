"use client";

import { getTranslations } from "next-intl/server";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { MockupShell } from "@/components/chrome/MockupShell";

type Surface =
  | "chat" | "inbox" | "approvals" | "summaries" | "notes"
  | "people" | "opportunities" | "tasks" | "calendar" | "plans"
  | "memory"
  | "settings-account" | "settings-email" | "settings-runtime"
  | "settings-appearance" | "settings-danger";

const ALLOWED: Surface[] = [
  "chat", "inbox", "approvals", "summaries", "notes", "people",
  "opportunities", "tasks", "calendar", "plans", "memory",
  "settings-account", "settings-email", "settings-runtime",
  "settings-appearance", "settings-danger"
];

const isSurface = (v: string | null): v is Surface =>
  v !== null && (ALLOWED as string[]).includes(v);

function Inner() {
  const params = useSearchParams();
  const raw = params.get("surface");
  const initial: Surface = isSurface(raw) ? raw : "chat";
  return <MockupShell initial={initial} />;
}

export default function MockupsPage() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
