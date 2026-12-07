import { describe, expect, it } from "vitest";
import { accountSendReceipt, nativeSendId } from "./email-accounts";
describe("account send receipts", () => {
  it("keeps identical native IDs isolated across accounts", () => {
    expect(accountSendReceipt("a", "native-id")).not.toBe(
      accountSendReceipt("b", "native-id"),
    );
  });
  it.each(["opaque:id/+=", "<smtp-id@example.com>", "消息-id"])(
    "preserves native identifier %s",
    (id) => expect(nativeSendId("a", accountSendReceipt("a", id))).toBe(id),
  );
  it("rejects a different account or malformed encoding", () => {
    expect(nativeSendId("b", accountSendReceipt("a", "id"))).toBeNull();
    expect(nativeSendId("a", "account:a:%bad")).toBeNull();
  });
});
