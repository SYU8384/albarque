import { describe, expect, it } from "vitest";
import { settlingPhrase, type SettledRequest, type SettlingMail } from "./request-settlement";

const request = (patch: Partial<SettledRequest> = {}): SettledRequest => ({
  subject: "Hoshi Card: verify your address change", suggestedAction: "Verify the address change request through the official app.",
  receivedAt: "2026-11-10T00:00:00Z", flags: [], ...patch,
});
const later = (patch: Partial<SettlingMail> = {}): SettlingMail => ({
  subject: "Hoshi Card: address change completed", summary: "Your address change was completed.", receivedAt: "2026-11-12T00:00:00Z", ...patch,
});

describe("settlingPhrase", () => {
  it("settles a request when a later email states completion about the same matter", () => {
    expect(settlingPhrase(request(), later())).toMatch(/completed/i);
  });
  it("needs a completion statement, not just the same subject", () => {
    expect(settlingPhrase(request(), later({ subject: "Hoshi Card: address change reminder", summary: "Please verify your address change." }))).toBeUndefined();
  });
  it("needs the same subject matter, not just a completion statement", () => {
    expect(settlingPhrase(request(), later({ subject: "Order shipped", summary: "Your order was completed and shipped." }))).toBeUndefined();
  });
  it("matches on a reference number alone", () => {
    const invoice = request({ subject: "Invoice INV166803834 due", suggestedAction: "Pay the invoice." });
    expect(settlingPhrase(invoice, later({ subject: "Payment received", summary: "Payment received for INV166803834." }))).toMatch(/received/i);
  });
  it("only counts an email that arrived after the request", () => {
    expect(settlingPhrase(request(), later({ receivedAt: "2026-11-09T00:00:00Z" }))).toBeUndefined();
    expect(settlingPhrase(request(), later({ receivedAt: "not a date" }))).toBeUndefined();
  });
  it("never settles security or risk mail", () => {
    expect(settlingPhrase(request({ flags: ["security"] }), later())).toBeUndefined();
    expect(settlingPhrase(request({ flags: ["risk"] }), later())).toBeUndefined();
  });
  it("reads Japanese and Chinese completion and a shared quoted name", () => {
    const pension = request({ subject: "「国民年金保険料学生納付特例」の申請を送信できませんでした", suggestedAction: "マイナポータルで申請内容を確認する" });
    expect(settlingPhrase(pension, later({ subject: "「国民年金保険料学生納付特例」の申請を受け付けました", summary: "" }))).toBe("受け付けました");
    const visa = request({ subject: "Ko-fi 邮箱验证 verification-8841234", suggestedAction: "确认邮箱" });
    expect(settlingPhrase(visa, later({ subject: "邮箱验证成功", summary: "verification-8841234 已完成" }))).toBeTruthy();
  });
  it("does not treat thanks or a short generic word as a match", () => {
    expect(settlingPhrase(request({ subject: "Notice", suggestedAction: "Check it." }), later({ subject: "Notice", summary: "Thanks, it was completed." }))).toBeUndefined();
    expect(settlingPhrase(request({ subject: "お知らせ", suggestedAction: "確認する" }), later({ subject: "お知らせ", summary: "完了しました" }))).toBeUndefined();
  });
});
