import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ mirror: vi.fn() }));
vi.mock("./mail-actions", () => ({ mirrorAccountMessageAction: mocks.mirror, mirrorBulkAccountReadState: vi.fn() }));
import { mirrorEmailMessageCommandToGmail } from "./email-commands";
import type { EmailMessageRow } from "./email-service-types";

const row = { id: "m1", account_id: "account", provider: "outlook" } as unknown as EmailMessageRow;
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true"); mocks.mirror.mockResolvedValue({ localOnly: false }); });

it.each([
  ["archive", "archive"], ["mark_trash", "trash"], ["mark_spam", "spam"], ["not_spam", "not_spam"], ["restore", "restore"],
] as const)("sends %s to the account mirror as %s", async (command, action) => {
  await mirrorEmailMessageCommandToGmail("owner", row, command);
  expect(mocks.mirror).toHaveBeenCalledExactlyOnceWith("owner", "m1", action);
});
it.each(["mark_fyi", "mark_important", "mark_waiting"] as const)("keeps %s in Albarque", async (command) => {
  await mirrorEmailMessageCommandToGmail("owner", row, command);
  expect(mocks.mirror).not.toHaveBeenCalled();
});
