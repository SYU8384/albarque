import { expect, it } from "vitest";
import type { MailAccount } from "./email-accounts";
import { resolveNewMailSender } from "./mail-sender-default";

const accounts = ["primary", "work", "other"].map(id => ({ id, status: "connected", enabled: true } as MailAccount));
it("uses primary for all accounts and multiple selections, even outside that selection", () => {
  expect(resolveNewMailSender([], "primary", accounts)).toEqual({ accountId: "primary", reason: "primary" });
  expect(resolveNewMailSender(["work", "other"], "primary", accounts).accountId).toBe("primary");
});
it("uses the single selected mailbox independently of primary", () => {
  expect(resolveNewMailSender(["work"], "primary", accounts)).toEqual({ accountId: "work", reason: "current" });
  expect(resolveNewMailSender(["work", "work"], null, accounts).accountId).toBe("work");
});
it("does not invent a sender when primary is unset or unavailable", () => {
  expect(resolveNewMailSender([], null, accounts).reason).toBe("missing");
  expect(resolveNewMailSender([], "deleted", accounts)).toEqual({ accountId: "", reason: "unavailable" });
  for (const unavailable of [{ ...accounts[0], enabled: false }, { ...accounts[0], status: "disconnected" as const }]) {
    expect(resolveNewMailSender([], "primary", [unavailable, accounts[1]]).accountId).toBe("");
    expect(resolveNewMailSender(["primary"], "work", [unavailable, accounts[1]]).accountId).toBe("");
  }
});
