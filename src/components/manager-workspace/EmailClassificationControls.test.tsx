import { useState } from "react";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { EmailClassificationReview, MailStatusControls } from "./EmailClassificationControls";
import type { EmailTriageV2 } from "@/lib/types";
import { mailStatusFor, patchForMailStatus, reviewStateWithJob } from "@/lib/triage-decision";

const triage: EmailTriageV2 = { queue: "needs_reply", disposition: "inbox", priority: "medium", flags: [], reason: "Deterministic fallback triage.", summary: "Application", suggestedAction: "Submit", source: "fallback", labels: [], suggestedLabels: [], dismissedLabels: [], userLockedFields: [], version: 2 };

describe("email workflow controls", () => {
  it("preserves next step across destinations and does not change priority", async () => {
    const saved = vi.fn();
    function Harness() {
      const [value, setValue] = useState(triage);
      return <MailStatusControls triage={value} onChange={async patch => { saved(patch); setValue(current => ({ ...current, ...patch } as EmailTriageV2)); }} />;
    }
    renderWithIntl(<Harness />);
    expect(screen.queryByLabelText("Queue")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Mail status"), { target: { value: "important" } });
    await waitFor(() => expect(screen.queryByLabelText("Next step")).not.toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("Mail status"), { target: { value: "suggestions" } });
    await waitFor(() => expect(screen.getByLabelText("Next step")).toHaveValue("needs_reply"));
    await waitFor(() => expect(screen.getByLabelText("Next step")).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Next step"), { target: { value: "to_do" } });
    await waitFor(() => expect(screen.getByLabelText("Next step")).toHaveValue("to_do"));
    expect(saved.mock.calls.every(([patch]) => !("priority" in patch))).toBe(true);
  });
  it.each(["suggestions", "important", "waiting", "fyi", "done", "spam", "trash"] as const)("maps %s to its actual destination", workflow => {
    expect(mailStatusFor({ ...triage, ...(workflow === "suggestions" ? patchForMailStatus("suggestions", "to_do") : patchForMailStatus(workflow)) })).toBe(workflow);
  });
  it("localizes the workflow and next-step controls", () => {
    renderWithIntl(<MailStatusControls triage={triage} onChange={async () => {}} />, { locale: "zh-CN" });
    expect(screen.getByLabelText("邮件状态")).toHaveValue("suggestions");
    expect(screen.getByRole("option", { name: "需要回复" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "FYI" })).toBeInTheDocument();
  });
  it.each([
    ["pending", "Initial classification · review pending"], ["delayed", "Review delayed"], ["completed", "Reviewed by Manager"], ["rule", "Matched your rule"], ["organization_rule", "Matched an organization rule"], ["edited", "Edited by you"], ["paused", "Automatic review paused"],
  ] as const)("shows evidence-backed %s state", (reviewState, label) => {
    renderWithIntl(<EmailClassificationReview triage={{ ...triage, reviewState }} onReanalyze={async () => {}} />);
    expect(screen.getByRole("status")).toHaveTextContent(label);
    expect(screen.queryByText("Deterministic fallback triage.")).not.toBeInTheDocument();
  });
  it.each([
    ["en", "Only you move mail to Trash, so Manager archived this message instead."],
    ["ja", "ゴミ箱に移すのはあなただけなので、マネージャーはこのメッセージを代わりにアーカイブしました。"],
    ["zh-CN", "只有你可以把邮件移到废纸篓，因此 Manager 改为归档了这封邮件。"],
  ] as const)("says in %s why the Agent's Trash was archived", (locale, note) => {
    renderWithIntl(<EmailClassificationReview triage={{ ...triage, reviewState: "completed", trashGuarded: true }} onReanalyze={async () => {}} />, { locale });
    expect(screen.getByText(note)).toBeInTheDocument();
  });
  it("adds no Trash note to a message that was not guarded", () => {
    renderWithIntl(<EmailClassificationReview triage={{ ...triage, reviewState: "completed" }} onReanalyze={async () => {}} />);
    expect(screen.queryByText(/archived this message instead/)).not.toBeInTheDocument();
  });
  it("reports failed reanalysis without claiming completion", async () => {
    const retry = vi.fn().mockRejectedValue(new Error("blocked"));
    renderWithIntl(<EmailClassificationReview triage={{ ...triage, reviewState: "delayed" }} onReanalyze={retry} />);
    fireEvent.click(screen.getByRole("button", { name: "Reanalyze" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Review could not complete"));
    expect(screen.getByRole("status")).toHaveTextContent("Review delayed");
  });
});

it("does not let an old failed job overwrite a newer completed review", () => {
  const reviewed = {...triage, reviewState: "completed" as const, updatedAt: "2026-09-10T01:00:00Z"};
  expect(reviewStateWithJob(reviewed, {status:"failed",delayed:true,updatedAt:"2026-09-09T01:00:00Z"})).toBe("completed");
  expect(reviewStateWithJob(reviewed, {status:"pending",delayed:false,updatedAt:"2026-09-10T02:00:00Z"})).toBe("pending");
  expect(reviewStateWithJob({...triage,reviewState:"rule"}, {status:"failed",delayed:true,updatedAt:"2026-09-10T02:00:00Z"})).toBe("rule");
});
