import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it } from "vitest";
import en from "../../../messages/en.json";
import zh from "../../../messages/zh-CN.json";
import { ConversationStatus } from "./ConversationStatus";
import type { EmailTriageV2 } from "@/lib/types";
const triage: EmailTriageV2 = { queue: "waiting", disposition: "inbox", priority: "medium", reason: "Automatic conversation: waiting — Alice owes the signed contract.", nextCheckAt: "2026-12-03T09:00:00Z", flags: [], labels: [], suggestedLabels: [], dismissedLabels: [], summary: "", suggestedAction: "", source: "system", userLockedFields: [], version: 1 };
it.each(["en", "zh-CN"])("keeps reply ownership and the automatic next check internal: %s", locale => {
 render(<NextIntlClientProvider locale={locale} messages={locale === "en" ? en : zh}><ConversationStatus message={{ triage }}/></NextIntlClientProvider>);
 expect(screen.queryByText(/Alice owes|Waiting|等待回复|Next check|下次查看/)).toBeNull();
 expect(screen.getByText((locale === "en" ? en : zh).inbox.classification.workflows.fyi)).toBeInTheDocument();
 expect(screen.queryByRole("textbox")).not.toBeInTheDocument(); expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
it.each([["needs_reply", "Needs action"], ["to_do", "Needs action"], ["review", "For review"], ["fyi", "FYI"]] as const)("uses the explicit queue label for %s", (queue, label) => {
 render(<NextIntlClientProvider locale="en" messages={en}><ConversationStatus message={{ triage: {...triage, queue} }}/></NextIntlClientProvider>);
 expect(screen.getAllByText(label)).toHaveLength(1); expect(screen.queryByText(/Next check/)).not.toBeInTheDocument();
});
