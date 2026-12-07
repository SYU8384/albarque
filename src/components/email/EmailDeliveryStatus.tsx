"use client";
import { useLocale } from "next-intl";
import { emailDeliveryStatus } from "@/lib/email-delivery-status";
import type { EmailDraftState } from "@/lib/types";

export function EmailDeliveryStatus({ state }: { state: EmailDraftState }) {
  const status = emailDeliveryStatus(state, useLocale().startsWith("zh"));
  return <p role="status" className="email-status"><strong>{status.label}</strong>{status.detail ? ` · ${status.detail}` : ""}</p>;
}
