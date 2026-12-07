import { describe, expect, it } from "vitest";
import { classifyEmailBroadcast, deterministicBroadcastTriageDecision, fallbackEmailTriageV2, isRoutineScheduledBillingNotice, shouldSkipLlmEmailTriage, transactionalAttention } from "./email-triage-classification";

describe("deterministic Inbox classification without runtime setup", () => {
  it("keeps security incidents actionable", () => {
    const result = fallbackEmailTriageV2({ from: "alert@example.com", subject: "Security alert: unusual sign-in today", text: "Please review this security alert by today." }, { verificationMatched: false, providerConfirmation: false });
    expect(result).toMatchObject({ disposition: "inbox", queue: "to_do", priority: "high" });
    expect(result.flags).toEqual(expect.arrayContaining(["security", "deadline"]));
  });

  it("keeps generic broadcasts visible in FYI without bypassing runtime triage", () => {
    const event = { from: "newsletter@example.com", subject: "Weekly newsletter", text: "This week's long reads and podcasts. Unsubscribe or manage your preferences." };
    const result = fallbackEmailTriageV2(event, { verificationMatched: false, providerConfirmation: false });
    expect(result).toMatchObject({ disposition: "inbox", queue: "fyi", priority: "low", flags: [], labelSlugs: [] });
    expect(shouldSkipLlmEmailTriage(event, result).skip).toBe(false);
  });
});


describe("latest-message action evidence", () => {
  const classify = (text: string, subject = "Re: サブアドバイザーの申請に関しまして") => fallbackEmailTriageV2(
    { from: "person@example.com", subject, text }, { verificationMatched: false, providerConfirmation: false });
  it("keeps a Japanese application instruction actionable without inventing urgency", () => {
    expect(classify("林くん\n了解です。申請を進めてください。\n松田")).toMatchObject({ queue: "to_do", priority: "medium", disposition: "inbox" });
  });
  it.each([
    "了解です。ありがとうございます。",
    "了解です。ありがとうございます。\n\nOn Wed, Sep 9, 2026 at 2:24 PM Person <person@example.com> wrote:\n> 申請を進めてください。",
    "ありがとうございます。\n> 申請を進めてください。",
    "ありがとうございます。\n2026年9月9日 Personさんは書きました：\n申請を進めてください。",
  ])("does not inherit an old application request: %s", text => {
    expect(["review", "fyi"]).toContain(classify(text).queue);
  });
  it("recognizes a Chinese request outside the old English keyword list", () => {
    expect(classify("请继续办理。", "Re: 申请").queue).toBe("to_do");
  });
});

it("does not turn an English acknowledgement into the request quoted in its subject", () => {
  const result = fallbackEmailTriageV2({from:"person@example.com",subject:"Re: Please submit the application",text:"Thanks, received.\n\nOn Wed, Sep 9, 2026 Person wrote:\n> Please submit the application."},{verificationMatched:false,providerConfirmation:false});
  expect(["review", "fyi"]).toContain(result.queue);
});


describe("universal promotional routing", () => {
  it.each([
    { from: "v-mail@clinic.example", subject: "【明日まで！】対象商品20%OFF！", text: "お見逃しなく！通常価格から20%OFF。配信停止はこちら。" },
    { from: "v-mail@clinic.example", subject: "【明日まで！】早漏防止薬20%OFF！", text: "お見逃しなく！海外製ダポキセチン錠セットが20%OFF。未承認医薬品等について。国内の承認医薬品等の有無。配信停止はこちら。" },
  ])("keeps a compact Japanese promotional discount in FYI: $subject", event => {
    expect(fallbackEmailTriageV2(event, { verificationMatched: false, providerConfirmation: false })).toMatchObject({ queue: "fyi", priority: "low", disposition: "inbox", flags: [] });
  });
});


describe("promotion intent versus recipient-specific obligations", () => {
  const sender = "v-mail@clinic.example";
  it.each([
    ["【本日まで】２０％ＯＦＦ！", "メール配信停止はこちら。"],
    ["予約確定で20%OFF！", "今すぐ予約して割引を獲得。配信停止はこちら。"],
    ["【特別価格】20％オフ", "ご予約はこちら。クーポンコードを入力してください。"],
    ["限时优惠8折", "立即抢购，点击退订。"],
    ["20%OFF today", "Book now to claim the discount. Enter your coupon code at checkout. Unsubscribe."],
  ])("treats sales urgency and generic booking/coupon CTAs as FYI: %s", (subject, text) => {
    const event = { from: sender, subject, text };
    expect(classifyEmailBroadcast(event)).toMatchObject({ broadcast: true, personalActionException: false });
    expect(fallbackEmailTriageV2(event, { verificationMatched: false, providerConfirmation: false })).toMatchObject({ queue: "fyi", priority: "low", flags: [] });
    expect(deterministicBroadcastTriageDecision(event)?.classification.queue).toBe("fyi");
  });
  it.each([
    ["Your appointment is confirmed", "Your appointment is scheduled for October 26 at 15:00. Next time save 20%OFF. Unsubscribe."],
    ["ご予約ありがとうございます", "お申し込みの診療予約を承りました。次回20%OFF。配信停止はこちら。"],
    ["クリニックからのお知らせ", "予約番号 A123。診療日時は10月26日15時です。次回20%OFF。配信停止はこちら。"],
    ["【予約確定】ご予約内容の確認", "予約番号 A123。診療日時は10月26日15時です。次回20%OFF。配信停止はこちら。"],
    ["お支払いに失敗しました", "ご予約の決済を確認できませんでした。支払い方法をご確認ください。次回20%OFF。配信停止はこちら。"],
    ["Payment failed", "Your payment failed. Please update your payment method. Save 20%OFF next time. Unsubscribe."],
    ["承認のお願い", "申請を承認してください。配信停止はこちら。"],
    ["预约已确认", "您的预约时间为10月26日下午三点。下次8折。点击退订。"],
    ["支付失败", "请检查您的付款方式。下次8折。点击退订。"],
  ])("keeps genuine confirmations and obligations from the same sender out of FYI: %s", (subject, text) => {
    const event = { from: sender, subject, text };
    expect(classifyEmailBroadcast(event).personalActionException).toBe(true);
    expect(fallbackEmailTriageV2(event, { verificationMatched: false, providerConfirmation: false }).queue).not.toBe("fyi");
    expect(deterministicBroadcastTriageDecision(event)).toBeNull();
  });
});


describe("attention Inbox obligation precision", () => {
 const classify = (subject: string, text: string) => fallbackEmailTriageV2({from:"notification@shop.example",subject,text}, {verificationMatched:false,providerConfirmation:false});
 it.each([
  ["Your package was delivered", "Your order was delivered today. Track package. Please review your delivery experience. Contact support if you need help."],
  ["Your order has shipped", "Your shipment is on its way. Please confirm your delivery preferences if you want to change them."],
  ["配達完了のお知らせ", "ご注文の商品を配達しました。配送状況をご確認ください。レビューを投稿してください。"],
  ["您的包裹已送达", "订单配送完成。请确认收货信息，如有问题请联系客服。"],
  ["Your payment receipt", "Payment received. View your receipt. Please review our latest offers."],
  ["発送済み：ご注文の商品", "ご注文の商品を発送しました。明日お届け予定です。配送状況をご確認ください。"],
  ["您的订单正在派送中", "包裹派送中，请查看物流详情。"],
 ])("keeps routine notices out of attention: %s", (subject,text) => expect(classify(subject,text)).toMatchObject({queue:"fyi",priority:"low",flags:[]}));
 it.each([
  ["Delivery failed", "We could not deliver your package. Please arrange redelivery by Friday."],
  ["Payment failed", "Your payment failed. Please update your payment method."],
  ["再配達のお願い", "配達できませんでした。再配達を申し込んでください。"],
  ["配送失败", "无法送达您的包裹，请安排重新配送。"],
 ])("preserves real exceptions: %s", (subject,text) => expect(["to_do","review"]).toContain(classify(subject,text).queue));
});

it("does not inherit an HTML blockquote obligation in a routine notice",()=>{
 const result=fallbackEmailTriageV2({from:"notification@shop.example",subject:"Your package was delivered",text:"",html:"<p>Delivered today.</p><blockquote>Please submit your application.</blockquote>"},{verificationMatched:false,providerConfirmation:false});
 expect(result).toMatchObject({queue:"fyi",priority:"low"});
});


describe("authentication notices cannot be repaired as broadcasts", () => {
 it.each(["サービスにログインしました", "アカウントのログインを完了しましょう", "Verify your email address"])("preserves %s", subject => {
  const event={from:"noreply@service.example", subject, text:"Account access notice. Manage your email preferences. Unsubscribe."};
  expect(classifyEmailBroadcast(event).personalActionException).toBe(true);
  expect(deterministicBroadcastTriageDecision(event)).toBeNull();
 });
});

describe("routine scheduled billing and statement notices", () => {
  it("ignores unpaid footnotes on routine Sakura Card scheduled payment notices", () => {
    const sakura = {
      from: "info@mail.sakura-card.co.jp",
      subject: "【さくらカード】お支払予定金額のご案内",
      text: "2026年11月分のお支払予定金額をご案内いたします。\n[お支払方法]\n口座振替\n※お手続き時点で未払いのある方はご利用いただけません。",
    };
    expect(transactionalAttention(sakura)).toBeNull();
    expect(isRoutineScheduledBillingNotice(sakura)).toBe(true);
  });

  it("identifies routine statements, scheduled auto-debits, and regular invoices without consequences", () => {
    expect(isRoutineScheduledBillingNotice({
      from: "announce@ctr.kumo-card.co.jp",
      subject: "【重要】〔2026年12月分〕ご利用明細確定のお知らせ",
      text: "ご請求金額が確定いたしましたので「会員専用ネットサービス」よりご利用代金明細書をご確認ください。◆引落し日 2026年12月01日\n※既にお支払い済みでも行き違いでお送りする場合がございます。",
    })).toBe(true);
    expect(isRoutineScheduledBillingNotice({
      from: "hoshicard-info@mail.hoshi-card.co.jp",
      subject: "\uFEFF【ご確認ください】お引き落としは11月27日（金）です",
      text: "お引き落としのご案内です。11月26日（木）23時59分までに請求金額とお支払い口座をご確認ください。",
    })).toBe(true);
    expect(isRoutineScheduledBillingNotice({
      from: "noreply@notify.cloudflare.com",
      subject: "Your invoice is available",
      text: "Invoice ID: IN-87818761. Due on: November 8, 2026. Amount: $0.65.",
    })).toBe(true);
    expect(isRoutineScheduledBillingNotice({
      from: "billing@bank.example",
      subject: "Your Visa statement is ready",
      text: "AutoPay scheduled for December 1.",
    })).toBe(true);
    expect(isRoutineScheduledBillingNotice({
      from: "info@card.example",
      subject: "ご利用代金明細のお知らせ",
      text: "今月のご請求金額が確定しました。",
    })).toBe(true);
    expect(transactionalAttention({
      from: "noreply@notify.cloudflare.com",
      subject: "Your invoice is available",
      text: "Your invoice is due on November 8, 2026.",
    })).toBeNull();
  });

  it("does not suppress genuine payment failures or card-suspension deadlines (including on ※ lines)", () => {
    expect(isRoutineScheduledBillingNotice({
      from: "billing@card.example",
      subject: "Payment failed",
      text: "Your payment failed. Please update your payment method.",
    })).toBe(false);
    expect(isRoutineScheduledBillingNotice({
      from: "hoshicard-info@mail.hoshi-card.co.jp",
      subject: "【重要・再通知：12月8日(火)まで】お客様情報の確認・更新のお願い",
      text: "2026年12月8日（火）までにご回答が確認できない場合はカードのご利用を停止させていただく場合がございます。",
    })).toBe(false);
    expect(isRoutineScheduledBillingNotice({
      from: "hoshicard-info@mail.hoshi-card.co.jp",
      subject: "【ご確認ください】お引き落としは11月27日（金）です",
      text: "お引き落としのご案内です。\n※残高不足のためお引き落としができませんでした。至急ご入金ください。",
    })).toBe(false);
  });
});

describe("account restrictions cannot be repaired as broadcasts", () => {
 it.each([
  ["[Action required] Review documents for an account representative", "There's an open task on your account that needs attention. Provide an identity document for an account representative. Due: Past due. Impact: Incoming charges will be paused when you reach a payments volume of ¥1,588,100 if no action is taken. Payouts to your bank are paused as of Nov 8, 2026 until the requested information is provided. Manage your email preferences. Unsubscribe."],
  ["Your payouts have been paused", "We have paused payouts to your bank account. Update your details to resume. Unsubscribe."],
  ["Verify your identity to keep your account active", "Please verify your identity. Manage your email preferences."],
 ])("keeps the LLM assessment for: %s", (subject, text) => {
  const event = { from: "Stripe <notifications@stripe.com>", subject, text };
  expect(classifyEmailBroadcast(event).personalActionException).toBe(true);
  expect(deterministicBroadcastTriageDecision(event)).toBeNull();
 });
 it("still treats a payout feature announcement as a broadcast", () => {
  const event = { from: "Stripe <notifications@stripe.com>", subject: "Introducing instant payouts", text: "Get paid faster with instant payouts in 30 countries. Manage your email preferences. Unsubscribe." };
  expect(classifyEmailBroadcast(event).personalActionException).toBe(false);
 });
});
