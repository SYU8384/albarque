import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithIntl as render } from "../../../tests/utils/renderWithIntl";
import { MailboxHelp } from "./AccountHelp";
import { ContextHelp } from "../primitives/ContextHelp";
import en from "../../../messages/en.json";
import zh from "../../../messages/zh-CN.json";
import ja from "../../../messages/ja.json";
const copies = { en, "zh-CN": zh, ja };
describe.each(Object.keys(copies) as (keyof typeof copies)[])("contextual help in %s", locale => {
  it.each(["availability", "automaticAi", "sync", "gmailSync", "learningSources"] as const)("shows localized %s field help", topic => {
    render(<MailboxHelp topic={topic} />, { locale });
    const copy = copies[locale].mailboxHelp[topic];
    fireEvent.click(screen.getByRole("button", { name: copy.label }));
    expect(screen.getByRole("dialog")).toHaveTextContent(copy.body);
    fireEvent.keyDown(screen.getByRole("button"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it.each(["account", "affiliations", "plan", "runtime", "danger", "usage", "feedback"] as const)("shows %s guidance without a question mark", topic => {
    render(<ContextHelp topic={topic} />, { locale });
    expect(screen.getByText(copies[locale].contextHelp[topic])).toBeVisible();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
