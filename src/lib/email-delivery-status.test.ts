import { expect, it } from "vitest";
import { emailDeliveryStatus, sentMailStatus } from "./email-delivery-status";
it("labels mail sent from another app as mailbox mail instead of provider acceptance", () => {
  expect(sentMailStatus({ origin: "mailbox", state: "sent" }, "en")).toMatchObject({ label: "Sent from your mailbox", canSend: false });
  expect(sentMailStatus({ origin: "mailbox", state: "sent" }, "ja").label).toBe("メールボックスから送信");
  expect(sentMailStatus({ origin: "mailbox", state: "sent" }, "zh-CN").label).toBe("从邮箱发送");
  expect(sentMailStatus({ state: "sent" }, "en").label).toBe("Accepted by provider");
});
it("does not present provider acceptance as recipient delivery", () => {
  expect(emailDeliveryStatus("sent", true)).toMatchObject({ label: "服务商已接受", canSend: false });
  expect(emailDeliveryStatus("delivered", true).label).toBe("已送达");
});
it("keeps sending and uncertain outcomes blocked, allowing confirmed failures to be reviewed and retried", () => {
  expect(emailDeliveryStatus("delivery_unknown", false).canSend).toBe(false);
  expect(emailDeliveryStatus("sending", false).canSend).toBe(false);
  expect(emailDeliveryStatus("failed", false).canSend).toBe(true);
});
