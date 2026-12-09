import { describe, expect, it } from "vitest";
import { sanitizeEmailHtmlBody } from "./email-html-sanitizer";

describe("sanitizeEmailHtmlBody", () => {
  it.each(["119", "100", "150", "100%", "10"])("keeps legitimate image width %s", (width) => {
    expect(sanitizeEmailHtmlBody(`<img src="https://example.com/logo.png" width="${width}">`).html).toContain("logo.png");
  });
  it("inlines head styles before removing document chrome", () => {
    const result = sanitizeEmailHtmlBody('<html><head><title>Mail</title><style>.heading { color: red; font-size: 22px; } .preheader { display: none; }</style></head><body><div class="preheader">Preview only</div><div class="heading">Shipment</div></body></html>');
    expect(result.html).toContain("color: red");
    expect(result.html).toContain("font-size: 22px");
    expect(result.html).toContain("display: none");
    expect(result.html).not.toMatch(/<(head|style|title)\b/);
  });
  it("preserves safe body formatting without retaining document tags", () => {
    const result = sanitizeEmailHtmlBody('<html><head><style>body { font-family: Arial; color: green; }</style></head><body style="text-align: center"><p>Receipt</p></body></html>');
    expect(result.html).toContain("font-family: Arial");
    expect(result.html).toContain("color: green");
    expect(result.html).toContain("text-align: center");
    expect(result.html).not.toMatch(/<(html|body)\b/);
  });
  it("does not delete visible images with fractional opacity", () => {
    expect(sanitizeEmailHtmlBody('<img src="https://example.com/photo.png" width="225" style="opacity: 0.8">').html).toContain("photo.png");
  });
  it.each(['width="1"', "height='1'", "width=1", 'width="1px"', 'style="width: 1px; height: 1px"', 'style="opacity: 0"'])("removes an actual tracking image: %s", (attributes) => {
    expect(sanitizeEmailHtmlBody(`<img src="https://example.com/pixel.gif" ${attributes}>`).html).not.toContain("pixel.gif");
  });

  it("sanitizes newly retained head CSS and document attributes before display", () => {
    const result = sanitizeEmailHtmlBody('<html><head><style>.content { color: blue; position: fixed; background-image: url(https://example.com/tracker); }</style><script>alert(1)</script></head><body onload="alert(1)"><div class="content">Safe content</div><a href="javascript:alert(1)">Link</a></body></html>');
    expect(result.html).toContain("color: blue");
    expect(result.html).toContain("Safe content");
    expect(result.html).not.toMatch(/<script|onload|javascript:|position:|url\(/);
  });
  it("strips unsafe email chrome and shows normal remote images by default", () => {
    const result = sanitizeEmailHtmlBody(`
      <!doctype html>
      <html>
        <head><script>alert(1)</script><style>body{display:none}</style></head>
        <body>
          <p>Hello <strong>Wen</strong></p>
          <img src="https://example.com/photo.png" alt="Photo">
          <img src="https://tracker.example.com/pixel.gif" width="1" height="1">
          <a href="javascript:alert(1)" onclick="bad()">bad link</a>
        </body>
      </html>
    `);

    expect(result.html).toContain("Hello");
    expect(result.html).toContain(`src="https://example.com/photo.png"`);
    expect(result.html).not.toContain("pixel.gif");
    expect(result.html).not.toContain("<script");
    expect(result.html).not.toContain("javascript:");
    expect(result.html).not.toContain("onclick");
    expect(result.blockedRemoteImageCount).toBe(0);
    expect(result.hasBlockedRemoteImages).toBe(false);
  });

  it("allows normal remote images explicitly", () => {
    const result = sanitizeEmailHtmlBody(`<p>Photo</p><img src="https://example.com/photo.png" alt="Photo">`, {
      allowRemoteImages: true
    });

    expect(result.html).toContain(`src="https://example.com/photo.png"`);
    expect(result.blockedRemoteImageCount).toBe(0);
    expect(result.hasBlockedRemoteImages).toBe(false);
  });

  it("blocks normal remote images when explicitly disabled", () => {
    const result = sanitizeEmailHtmlBody(`<p>Photo</p><img src="https://example.com/photo.png" alt="Photo">`, {
      allowRemoteImages: false
    });

    expect(result.html).toContain("[image blocked]");
    expect(result.html).not.toContain(`src="https://example.com/photo.png"`);
    expect(result.blockedRemoteImageCount).toBe(1);
    expect(result.hasBlockedRemoteImages).toBe(true);
  });

  it("preserves safe inline styles", () => {
    const result = sanitizeEmailHtmlBody(
      `<td style="color: red; padding: 10px; font-size: 14px; background-color: #fff;">Hello</td>`
    );

    expect(result.html).toContain("color: red");
    expect(result.html).toContain("padding: 10px");
    expect(result.html).toContain("font-size: 14px");
    expect(result.html).toContain("background-color: #fff");
  });

  it("retains safe layout styles without letting email markup defeat phone containment", () => {
    const result = sanitizeEmailHtmlBody(
      '<div style="width: 600px !important; min-width: 600px !important; color: red !important;">Newsletter</div>'
    );

    expect(result.html).toContain("width: 600px");
    expect(result.html).toContain("min-width: 600px");
    expect(result.html).toContain("color: red");
    expect(result.html).not.toContain("!important");
  });

  it("strips dangerous CSS properties", () => {
    const result = sanitizeEmailHtmlBody(
      `<div style="position: fixed; top: 0; left: 0; z-index: 9999; color: red;">overlay</div>`
    );

    expect(result.html).toContain("color: red");
    expect(result.html).not.toContain("position");
    expect(result.html).not.toContain("z-index");
  });

  it("strips expression() and -moz-binding CSS values", () => {
    const result = sanitizeEmailHtmlBody(
      `<div style="width: expression(document.body.clientWidth); color: blue;">xss</div>`
    );

    expect(result.html).toContain("color: blue");
    expect(result.html).not.toContain("expression");
  });

  it("blocks url() in background-image for tracking prevention", () => {
    const result = sanitizeEmailHtmlBody(
      `<div style="background-image: url(https://tracker.com/pixel.gif); color: green;">tracked</div>`
    );

    expect(result.html).toContain("color: green");
    expect(result.html).not.toContain("url(");
    expect(result.html).not.toContain("tracker.com");
  });

  it("allows CSS gradients in background-image", () => {
    const result = sanitizeEmailHtmlBody(
      `<div style="background-image: linear-gradient(to right, red, blue);">gradient</div>`
    );

    expect(result.html).toContain("linear-gradient");
  });

  it("inlines embedded style blocks onto elements", () => {
    const result = sanitizeEmailHtmlBody(`
      <style>.greeting { color: green; font-size: 18px; }</style>
      <p class="greeting">Hello</p>
    `);

    expect(result.html).toContain("color: green");
    expect(result.html).toContain("font-size: 18px");
    expect(result.html).not.toContain("<style");
  });

  it("preserves safe ellipsis containment for non-wrapping retail card titles", () => {
    const result = sanitizeEmailHtmlBody(`
      <style>
        .recommendation-card { display: inline-block; width: 31%; }
        .recommendation-title {
          display: block;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
      </style>
      <div class="recommendation-card"><a class="recommendation-title">First long product title</a></div>
      <div class="recommendation-card"><a class="recommendation-title">Second long product title</a></div>
      <div class="recommendation-card"><a class="recommendation-title">Third long product title</a></div>
    `);

    expect(result.html).toContain("white-space: nowrap");
    expect(result.html).toContain("overflow: hidden");
    expect(result.html).toContain("text-overflow: ellipsis");
  });

  it("preserves table layout attributes", () => {
    const result = sanitizeEmailHtmlBody(
      `<table width="600" bgcolor="#ffffff" cellpadding="0" cellspacing="0" border="0" align="center">
        <tr bgcolor="#f0f0f0">
          <td width="300" align="center" valign="top">Cell</td>
        </tr>
      </table>`
    );

    expect(result.html).toContain('width="600"');
    expect(result.html).toContain('bgcolor="#ffffff"');
    expect(result.html).toContain('cellpadding="0"');
    expect(result.html).toContain('cellspacing="0"');
    expect(result.html).toContain('align="center"');
    expect(result.html).toContain('valign="top"');
    expect(result.html).toContain('width="300"');
  });

  it("preserves center tag", () => {
    const result = sanitizeEmailHtmlBody(
      `<center><table><tr><td>Centered content</td></tr></table></center>`
    );

    expect(result.html).toContain("<center>");
    expect(result.html).toContain("</center>");
    expect(result.html).toContain("Centered content");
  });

  it("resolves embedded cid images only through the supplied private attachment URLs", () => {
    const result = sanitizeEmailHtmlBody('<p>Logo</p><img src="cid:Logo@Example.com" alt="Logo">', {
      inlineImageUrls: { "logo@example.com": "/api/email/messages/m1/attachments/a1?disposition=inline" }
    });
    expect(result.html).toContain('src="/api/email/messages/m1/attachments/a1?disposition=inline"');
    expect(result.html).not.toContain("cid:");
  });

  it("replaces unresolved cid images with a readable fallback", () => {
    const result = sanitizeEmailHtmlBody('<img src="cid:missing@example.com" alt="Missing">');
    expect(result.html).toContain("[inline image unavailable]");
    expect(result.html).not.toContain("<img");
  });

  it("retains only mapped CID images for a rich forward", () => {
    const result = sanitizeEmailHtmlBody(
      '<p>Brand email</p><img src="cid:logo@example.com" alt="Logo"><img src="cid:missing@example.com" alt="Missing"><img src="https://tracker.example.com/pixel.gif" width="1" height="1">',
      { forwardInlineImageContentIds: { "logo@example.com": "forward-logo@albarque.local" } }
    );

    expect(result.html).toContain('src="cid:forward-logo@albarque.local"');
    expect(result.html).toContain("[inline image unavailable]");
    expect(result.html).not.toContain("pixel.gif");
  });

  it("returns empty result for blank input", () => {
    const result = sanitizeEmailHtmlBody("");
    expect(result.html).toBe("");
    expect(result.hasBlockedRemoteImages).toBe(false);
    expect(result.blockedRemoteImageCount).toBe(0);
  });
});

// The final parsed-attribute policy must cover URL spellings the raw prefilter misses.
it.each(["//tracker.example/pixel", "&#x2f;&#x2f;tracker.example/pixel", "https&#58;//tracker.example/pixel"])("blocks parsed remote image %s when images are hidden", src => {
  const result = sanitizeEmailHtmlBody(`<img src="${src}" width="200" height="100">`, { allowRemoteImages: false });
  expect(result.html).not.toContain("tracker.example");
  expect(result.hasBlockedRemoteImages).toBe(true);
  expect(result.blockedRemoteImageCount).toBe(1);
});

describe("email class names", () => {
  it("keeps quote markers and drops a sender's other class names", () => {
    const { html } = sanitizeEmailHtmlBody('<div class="gmail_quote connect-button om-inbox-refresh-button"><p class="heading">Hi</p></div>');
    expect(html).toContain('class="gmail_quote"');
    expect(html).not.toContain("connect-button");
    expect(html).not.toContain("om-inbox-refresh-button");
    expect(html).not.toContain("heading");
  });
});

it("renders allowed external mail images through the bounded HTTPS reader", () => {
  const html = '<img src="https://images.example.com/photo.jpg"><img src="/relative">';
  const view = sanitizeEmailHtmlBody(html, {allowRemoteImages:true, proxyRemoteImages:true});
  expect(view.html).toContain("/api/email/remote-image?url=https%3A%2F%2Fimages.example.com%2Fphoto.jpg");
  expect(view.html).not.toContain('src="/relative"');
  expect(sanitizeEmailHtmlBody(html, {allowRemoteImages:false, proxyRemoteImages:true}).html).not.toContain("/api/email/remote-image");
});
