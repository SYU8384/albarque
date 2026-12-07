import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailMessageTriageRow } from "./email-triage-types";

const mocks = vi.hoisted(() => ({ capabilities: vi.fn(), snapshot: vi.fn() }));
vi.mock("./ai-capabilities", () => ({ getAiCapabilities: mocks.capabilities }));
vi.mock("./email-conversation-lifecycle", () => ({ loadConversationSnapshot: mocks.snapshot }));

import { evaluateFreeNewsletter, observeFreeNewsletterShadow } from "./free-newsletter-shadow";

type Input = Parameters<typeof evaluateFreeNewsletter>[0];
const message: Input = {
  direction: "incoming", from: "Newsletter desk <news@example.com>", to: ["reader@example.invalid"], cc: [], bcc: [],
  subject: "Weekly newsletter", text: "This week: a collection of essays about spring gardens.",
  resendEmailId: "gmail:test", routeKey: "fixture", messageId: "test@example.com", references: [], attachments: [],
  receivedAt: "2026-11-12T00:00:00Z", gmailThreadId: "gmail-thread", gmailMessageId: "gmail-id",
  gmailLabels: ["INBOX", "CATEGORY_PROMOTIONS"], hasOriginalPlainText: true, hasSignedNewsletterHeaders: true,
  listId: "weekly.example.com", listUnsubscribe: "<https://example.com/leave>",
};

describe("shadow evaluation fixtures", () => {
  it.each([
    ["Weekly newsletter", "This week: a collection of essays about spring gardens."],
    ["Weekend reading digest", "Our editors selected three stories about design and culture."],
    ["今週のニュースレター", "今週は庭園と季節の花についての記事をお届けします。"],
    ["每周简报", "本期为大家带来三篇介绍园林与自然的文章。"],
  ])("recommends FYI for a corroborated editorial edition: %s", (subject, text) => {
    expect(evaluateFreeNewsletter({ ...message, subject, text })).toEqual({
      recommendation: "fyi", reason: "verified_editorial_newsletter",
    });
  });

  it("accepts a signed, HTML-only edition without List-ID or Promotions", () => {
    expect(evaluateFreeNewsletter({ ...message, gmailLabels: ["INBOX", "CATEGORY_UPDATES"], listId: undefined,
      subject: "Publishing news and new books", text: "Gmail preview", hasOriginalPlainText: false,
      html: "<p>All inside the latest issue of our book review.</p>" }).recommendation).toBe("fyi");
  });

  it("recognizes a recurring edition with an editorial teaser", () => {
    expect(evaluateFreeNewsletter({ ...message, gmailLabels: ["INBOX", "CATEGORY_UPDATES"],
      subject: "This Week: Design and Culture", text: "Plus, three essays on modern design. View in browser." }).recommendation).toBe("fyi");
  });

  const newsletterWithRsvp = "This week: a selection of stories on design. The tool generates a QR code your guests can scan to RSVP.";
  const newsletterWithPrompt = "This week: a selection of stories on design.\n\nView and copy today’s full prompt\n\n";
  const promptExample = "“Use your notes or a topic you need to know, and quiz yourself.”";

  it.each([
    { text: newsletterWithRsvp },
    { text: newsletterWithPrompt + promptExample },
    { text: "Preview", hasOriginalPlainText: false,
      html: "<p>This week: a selection of stories on design.</p><p>Example prompt:</p><p>Use your notes or a topic you need to know.</p>" },
  ])("recommends FYI when action language only describes article content", patch => {
    expect(evaluateFreeNewsletter({ ...message, ...patch }).recommendation).toBe("fyi");
  });

  it.each([
    ["a direct RSVP after an article mention", { text: newsletterWithRsvp + " Please RSVP by Friday." }],
    ["an RSVP with no clear third-party scope", { text: "This week: a selection of stories on design. Scan this QR code to RSVP." }],
    ["a direct request in the same paragraph as the prompt", { text: newsletterWithPrompt + promptExample + " Could you send the contract today?" }],
    ["a requirement with no example marker", { text: "This week: a selection of stories on design.\nYou need to know how to submit your form." }],
    ["a requirement in an example with uncertain scope", { text: newsletterWithPrompt + "You need to send your tax form today." }],
    ["a security notice in the other MIME alternative", { text: newsletterWithRsvp, html: "<p>Security alert: unusual sign-in.</p>" }],
    ["a request in the subject", { subject: "Weekly newsletter: please reply by Friday", text: newsletterWithRsvp }],
    ["a provider Important label", { text: newsletterWithRsvp, gmailLabels: ["INBOX", "IMPORTANT"] }],
  ] satisfies Array<[string, Partial<Input>]>)("protects %s", (_label, patch) => {
    expect(evaluateFreeNewsletter({ ...message, ...patch }).recommendation).toBe("keep_in_inbox");
  });

  const sportsDigest = {
    from: "League news <news@example.com>", subject: "Who tops the rankings after Matchday 8?",
    text: "Matchday 8 results are in.\nHighlights\nResults\nStandings\nUnsubscribe from the Premier League newsletter at any time.",
  };
  const brandedReading = {
    from: "鉄道写真ニュースレター <news@example.com>", subject: "撮影地の選び方",
    text: "おすすめ記事のご紹介\n鉄道写真家が、車窓と季節の風景を紹介します。\n\n撮影誌公式アカウント\n公式YouTube\n\n返信メールでのお問い合わせは承りかねます。",
  };
  const passwordArticle = "This week: a selection of stories on design. Linking your bank account doesn’t mean sharing your password.";

  it.each([
    ["a no-reply footer", { text: message.text + "\n\nPlease do not reply to this email." }],
    ["a Japanese reading edition and footer", brandedReading],
    ["a Japanese edition with a plain-text viewing notice", {
      subject: "今週の鉄道写真", text: "メールがうまく表示されない方はこちらをご覧ください\r\nhttps://example.com/view\r\n",
      html: "<h1>鉄道写真ニュースレター</h1><p>2026年11月4日号</p><p>おすすめ記事をお届けします。</p><p>このニュースレターの発信元アドレスに返信しないでください。送信専用です。</p>",
    }],
    ["a descriptive password mention", { text: passwordArticle }],
    ["a sports digest with a matchday and three sections", sportsDigest],
  ] satisfies Array<[string, Partial<Input>]>)("recommends FYI for %s", (_label, patch) => {
    expect(evaluateFreeNewsletter({ ...message, ...patch }).recommendation).toBe("fyi");
  });

  it.each([
    ["a direct request next to a no-reply footer", { text: message.text + "\n\nPlease do not reply to this email. Please upload the form." }],
    ["a password reset after article copy", { text: passwordArticle + " Reset your password before Friday." }],
    ["an ambiguous password instruction", { text: message.text + " Enter your password to continue." }],
    ["a password instruction in the subject", { subject: "Weekly newsletter: reset your password", text: passwordArticle }],
    ["an account warning next to a social footer", { ...brandedReading, text: brandedReading.text + "\nアカウントの認証が必要です。" }],
    ["a reply request in Japanese after the footer", { ...brandedReading, text: brandedReading.text + "\n金曜日までに返信してください。" }],
    ["a sports alert without roundup sections", { ...sportsDigest, text: "A new score is live. Unsubscribe from the Premier League newsletter." }],
    ["a sports digest with a ticket invoice", { ...sportsDigest, text: sportsDigest.text + "\nYour invoice for the tickets is ready." }],
    ["a sports digest with an action in the alternate MIME body", { ...sportsDigest, html: "<p>Please confirm your booking.</p>" }],
    ["a sports digest marked Important", { ...sportsDigest, gmailLabels: ["INBOX", "IMPORTANT"] }],
  ] satisfies Array<[string, Partial<Input>]>)("protects %s", (_label, patch) => {
    expect(evaluateFreeNewsletter({ ...message, ...patch }).recommendation).toBe("keep_in_inbox");
  });

  const uefaEdition = {
    from: "UEFA Champions League <editorial@mail.uefa.com>", subject: "European football this week",
    text: "See yesterday’s goals.\nHighlights\nResults\nStandings\nUpcoming matches\nUEFA Champions League newsletter",
  };
  const uefaPreview = {
    ...uefaEdition,
    text: "Games this week.\nUpcoming matches\nWhere to watch\nStandings\n" +
      "https://example.com/preview?id=" + "x".repeat(600) + "\nMatchday 8\nUEFA Champions League newsletter",
  };
  const sbsWatchlist = {
    from: "SBS On Demand <editorial@email.ondemand.sbs.com.au>", subject: "This weekend on SBS",
    text: "Our picks this weekend",
    html: "<p>Plus: A classic is leaving</p><p>Having trouble reading this email? View online</p><h2>Trending this week</h2><p>Three films to watch</p><p>What's New</p><p>What's Leaving</p><p>Sport Watchlist</p>",
  };
  const foreignAffairsEdition = {
    from: "Foreign Affairs editor <editorial@foreignaffairs.com>", subject: "Europe after the elections",
    text: "Foreign Affairs Editor’s Spotlight\nNovember 5, 2026 | View in browser\nAn essay on diplomacy.\nUntil next week,\nEditor, Foreign Affairs",
  };

  it.each([
    ["a UEFA recap without a matchday number", uefaEdition],
    ["a UEFA fixture preview", uefaPreview],
    ["an SBS editorial watchlist", sbsWatchlist],
    ["a dated Foreign Affairs editorial digest", foreignAffairsEdition],
  ] satisfies Array<[string, Partial<Input>]>)("recommends FYI for %s", (_label, patch) => {
    expect(evaluateFreeNewsletter({ ...message, ...patch }).recommendation).toBe("fyi");
  });

  it.each([
    ["a UEFA ticket notice", { ...uefaEdition, text: uefaEdition.text + "\nPayment is due for your booking." }],
    ["an ambiguous UEFA score alert", { ...uefaEdition, text: "See yesterday’s goals.\nResults\nUEFA Champions League newsletter" }],
    ["a watchlist impersonator", { ...sbsWatchlist, from: "SBS On Demand <news@publisher.example>" }],
    ["an unsigned publisher digest", { ...foreignAffairsEdition, hasSignedNewsletterHeaders: undefined }],
    ["an SBS promotion with generic links", { ...sbsWatchlist, html: "<p>Watch now</p><p>What's New</p><p>Movie Highlights</p>" }],
    ["an SBS password reset in the plain alternative", { ...sbsWatchlist, text: "Reset your password by Friday." }],
    ["a Foreign Affairs notice with only the masthead", { ...foreignAffairsEdition, text: "Foreign Affairs Editor’s Spotlight\nYour subscription has expired." }],
    ["a Foreign Affairs billing alert in the subject", { ...foreignAffairsEdition, subject: "Billing notice" }],
    ["an otherwise clear Important newsletter", { ...uefaPreview, gmailLabels: ["INBOX", "IMPORTANT"] }],
  ] satisfies Array<[string, Partial<Input>]>)("protects %s", (_label, patch) => {
    expect(evaluateFreeNewsletter({ ...message, ...patch }).recommendation).toBe("keep_in_inbox");
  });

  const taaftExample = {
    from: "AI news <editorial@mail.theresanaiforthat.com>",
    text: message.text + "\nThe tool flags things like a broken checkout or an invoice nobody paid. Every time you need to find something like an order number, its search can help.",
  };
  const digitalOceanEdition = {
    from: "DigitalOcean <editorial@info.digitalocean.com>", subject: "The DigitalOcean Newsletter: October 2026",
    hasOriginalPlainText: false,
    html: "<h1>The DigitalOcean Newsletter</h1><p>A look at the latest news.</p><h2>Product Announcements</h2><p>New tools.</p><h2>Customer Corner</h2><p>A customer story.</p>",
  };
  const monthlyWatchlist = {
    ...sbsWatchlist,
    html: sbsWatchlist.html.replace("Trending this week", "What to watch next") + "<h2>Leaving soon</h2>",
  };
  const eventAnnouncement = {
    subject: "Free technology festival this weekend",
    text: "2026年10月30日号＜PR＞\n入場無料のテクノロジーイベントを紹介します。",
  };

  it.each([
    ["a TAAFT article describing unpaid invoices and order searches", taaftExample],
    ["a DigitalOcean monthly roundup with both editorial sections", digitalOceanEdition],
    ["an SBS monthly watchlist with two programming sections", monthlyWatchlist],
    ["a dated informational event announcement", eventAnnouncement],
  ] satisfies Array<[string, Partial<Input>]>)("recommends FYI for %s", (_label, patch) => {
    expect(evaluateFreeNewsletter({ ...message, ...patch }).recommendation).toBe("fyi");
  });

  it.each([
    ["a direct billing request beside the TAAFT article", { ...taaftExample, text: taaftExample.text + "\nYour invoice is due tomorrow." }],
    ["a direct order request beside the TAAFT article", { ...taaftExample, text: taaftExample.text + "\nYou need to find your order number and send it to us." }],
    ["an invoice example from a different sender", { ...taaftExample, from: message.from }],
    ["a DigitalOcean notice with missing edition sections", { ...digitalOceanEdition, html: "<h1>The DigitalOcean Newsletter</h1><p>A new release.</p>" }],
    ["a DigitalOcean roundup with a payment request", { ...digitalOceanEdition, html: digitalOceanEdition.html + "<p>Please pay your invoice.</p>" }],
    ["an SBS monthly variant without a leaving section", { ...monthlyWatchlist, html: monthlyWatchlist.html.replace("<h2>Leaving soon</h2>", "") }],
    ["an SBS monthly watchlist with a password instruction in plain text", { ...monthlyWatchlist, text: "Please reset your password." }],
    ["an Important event announcement", { ...eventAnnouncement, gmailLabels: ["INBOX", "IMPORTANT"] }],
  ] satisfies Array<[string, Partial<Input>]>)("protects %s", (_label, patch) => {
    expect(evaluateFreeNewsletter({ ...message, ...patch }).recommendation).toBe("keep_in_inbox");
  });

  const womensPreview = {
    ...uefaEdition,
    text: "Several fixtures this weekend. Upcoming\nmatches\nWhere to watch\nStandings\nWhat to look out for\nWomen's Football newsletter",
  };
  const weeklyEdition = {
    subject: "This Week: Around the world",
    text: "An introduction to the edition",
    html: "<p>November 1, 2026 | View in browser</p><p>Read our coverage from three regions.</p><p>You're receiving this because you signed up for the World This Week newsletter.</p>",
  };
  const themedWatchlist = {
    ...sbsWatchlist,
    html: sbsWatchlist.html.replace("<h2>Trending this week</h2>",
      "<h2>What's leaving in November?</h2><p>Read More</p><p>Watch Now</p><p>Watch Now</p>"),
  };
  const productRoundup = {
    subject: "New in Example: Three October releases",
    text: "October brought three updates.\n---\nFile tools\n---\nFiles are now easier to find.\n---\nSearch improvements\n---\nFind documents faster.\n---\nDark mode\n---\nOpen your account menu and, under Theme, choose Light, Dark, or System.\nUnsubscribe from this list.",
  };
  const articleExamples = {
    text: message.text + "\n5. Where would you go to learn a traditional craft?\nA tool converts a PDF bank statement into a spreadsheet.",
  };

  it.each([
    ["a UEFA Women's Football fixture preview", womensPreview],
    ["a dated weekly edition with a subscriber footer", weeklyEdition],
    ["an SBS themed watchlist with multiple viewing links", themedWatchlist],
    ["a monthly product roundup with a theme example", productRoundup],
    ["examples of a numbered question and document conversion", articleExamples],
    ["an article about management of an official LINE profile", {
      text: "2026年10月28日号\n新しいツールを発表、広告とLINE公式アカウントの運用を対話で支援。",
    }],
  ] satisfies Array<[string, Partial<Input>]>)("recommends FYI for %s", (_label, patch) => {
    expect(evaluateFreeNewsletter({ ...message, ...patch }).recommendation).toBe("fyi");
  });

  it.each([
    ["a women's football ticket alert", { ...womensPreview, text: womensPreview.text + "\nPlease confirm your booking." }],
    ["a weekly teaser without subscription evidence", { ...weeklyEdition, html: "<p>November 1, 2026 | View in browser</p>" }],
    ["a themed watchlist with only one viewing link", { ...themedWatchlist, html: themedWatchlist.html.replace("<p>Watch Now</p>", "") }],
    ["a product alert without roundup sections", { ...productRoundup, text: "October brought three updates. Unsubscribe from this list." }],
    ["an actual security request in the roundup", { ...productRoundup, html: "<p>Action required: Verify your account.</p>" }],
    ["a real bank statement request beside an example", { text: articleExamples.text + "\nWould you upload your bank statement?" }],
    ["a real LINE account warning in an edition", { text: "2026年10月28日号\nLINE公式アカウントの認証が必要です。" }],
    ["a clear product roundup marked Important", { ...productRoundup, gmailLabels: ["INBOX", "IMPORTANT"] }],
  ] satisfies Array<[string, Partial<Input>]>)("protects %s", (_label, patch) => {
    expect(evaluateFreeNewsletter({ ...message, ...patch }).recommendation).toBe("keep_in_inbox");
  });

  const hold: Array<[string, Partial<Input>]> = [
    ["ambiguous newsletter subject", { subject: "Our latest news" }],
    ["provider label alone", { hasSignedNewsletterHeaders: undefined }],
    ["unsigned unsubscribe or List-ID", { hasSignedNewsletterHeaders: undefined, gmailLabels: ["INBOX"] }],
    ["non-Gmail transport", { gmailMessageId: undefined, gmailThreadId: undefined }],
    ["Gmail starred", { gmailLabels: ["INBOX", "CATEGORY_PROMOTIONS", "STARRED"] }],
    ["Gmail important", { gmailLabels: ["INBOX", "CATEGORY_PROMOTIONS", "IMPORTANT"] }],
    ["Gmail Trash", { gmailLabels: ["CATEGORY_PROMOTIONS", "TRASH"] }],
    ["Gmail Spam", { gmailLabels: ["CATEGORY_PROMOTIONS", "SPAM"] }],
    ["outgoing", { direction: "outgoing" }],
    ["reply header", { inReplyTo: "parent" }],
    ["reference chain", { references: ["parent"] }],
    ["forwarded", { forwardingSource: "automatic_forward" }],
    ["reply subject", { subject: "Re: Weekly newsletter" }],
    ["snippet only", { hasOriginalPlainText: false }],
    ["newsletter signup email", { subject: "Newsletter", text: "You are subscribed. Your preferences have been updated." }],
    ["sales email from a publisher", { subject: "75% off ends tomorrow", text: "View in browser. Get access to our reporting today." }],
    ["optional call to public action", { text: "通巻1225号。声を届けてください！" }],
    ["weekly prefix without an edition", { subject: "This Week: Product sale", text: "View in browser. Get 30% off through Friday." }],
    ["large content", { text: "a".repeat(32001) }],
    ["attachment", { attachments: [{ filename: "invoice.pdf" } as Input["attachments"][number]] }],
    ["newsletter with no editorial body evidence", { text: "Thank you for reading our messages." }],
    ["newsletter subscription confirmation", { text: "Newsletter subscription confirmed." }],
    ["mixed stream invoice", { text: "Your invoice is attached. Payment is due on Friday." }],
    ["mixed stream receipt", { text: "Your receipt for order 123 is ready." }],
    ["mixed stream billing change", { text: "Your subscription renewal price changes on Friday." }],
    ["security notice", { text: "Security alert: we saw an unusual sign-in." }],
    ["an invitation requiring RSVP", { text: "Invitation to your appointment. Please RSVP by Friday." }],
    ["direct request", { text: "Could you send the manuscript by Friday?" }],
    ["Japanese obligation", { text: "提出書類をご確認ください。期限は金曜日です。" }],
    ["Chinese account message", { text: "你的账户有一笔待付款，请确认后支付。" }],
    ["HTML alternative with an encoded obligation", { html: "<p>Action&nbsp;required: sign the form.</p>" }],
  ];
  it.each(hold)("leaves %s in Inbox", (_label, patch) => {
    expect(evaluateFreeNewsletter({ ...message, ...patch }).recommendation).toBe("keep_in_inbox");
  });
});

describe("shadow observation", () => {
  const row = { id: "message-id", user_id: "owner-id", triage_disposition: "inbox", triage_queue: "review" } as EmailMessageTriageRow;
  const db = {} as Parameters<typeof observeFreeNewsletterShadow>[2];
  const current = { id: row.id, direction: "incoming", queue: "review", disposition: "inbox" };
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.capabilities.mockResolvedValue({ plan: { tier: "free" } });
    mocks.snapshot.mockResolvedValue({ completeMembership: true, context: { complete: false, messages: [current] } });
    vi.spyOn(console, "info").mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it("logs only the decision and baseline queue for an isolated message", async () => {
    await observeFreeNewsletterShadow(message, row, db);
    expect(mocks.snapshot).toHaveBeenCalledWith(row.user_id, row.id, db);
    expect(console.info).toHaveBeenCalledWith("[free-newsletter-shadow]", {
      version: 7, baselineQueue: "review", recommendation: "fyi", reason: "verified_editorial_newsletter",
    });
  });

  it("does not observe a Pro account", async () => {
    mocks.capabilities.mockResolvedValue({ plan: { tier: "pro" } });
    await observeFreeNewsletterShadow(message, row, db);
    expect(console.info).not.toHaveBeenCalled();
    expect(mocks.snapshot).not.toHaveBeenCalled();
  });

  it.each([
    { complete: true, messages: [{ direction: "outgoing" }, current] },
    { complete: false, messages: [current] },
    { complete: true, messages: [{ ...current, queue: "waiting" }] },
  ])("defers a conversation when isolation is not proven", async context => {
    mocks.snapshot.mockResolvedValue({ context, completeMembership: context.complete });
    await observeFreeNewsletterShadow(message, row, db);
    expect(console.info).toHaveBeenCalledWith("[free-newsletter-shadow]",
      expect.objectContaining({ recommendation: "keep_in_inbox", reason: "unverified_conversation" }));
  });

  it.each([{ triage_user_locked_fields: ["queue"] }, { triage_flags: ["security"] }])(
    "does not evaluate manually protected or flagged messages", async protection => {
    await observeFreeNewsletterShadow(message, { ...row, ...protection }, db);
    expect(mocks.snapshot).not.toHaveBeenCalled();
    expect(console.info).toHaveBeenCalledWith("[free-newsletter-shadow]",
      expect.objectContaining({ recommendation: "keep_in_inbox", reason: "provider_or_user_placement" }));
  });

  it("handles unavailable thread context without failing mail delivery", async () => {
    mocks.snapshot.mockRejectedValue(new Error("temporary lookup failure"));
    await observeFreeNewsletterShadow(message, row, db);
    expect(console.info).toHaveBeenCalledWith("[free-newsletter-shadow]",
      expect.objectContaining({ recommendation: "keep_in_inbox", reason: "context_unavailable" }));
  });
});
