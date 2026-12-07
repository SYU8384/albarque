import { describe, expect, it } from "vitest";
import { buildEmailCardPreview, stripEmailHtml } from "./email-card-preview";

describe("buildEmailCardPreview", () => {
  it("hides long tracking urls from marketing emails", () => {
    const result = buildEmailCardPreview({
      subject: "Build your music library, the PRO way",
      textBody:
        "Build your music library, the PRO way https://cdn.eu1.exponea.com/musescore/e/abc123?utm_source=newsletter&click=1"
    });

    expect(result.preview).toBe("Build your music library, the PRO way [link hidden]");
    expect(result.flags).toContain("tracking_links_hidden");
  });

  it("falls back to sanitized html when plain text is missing", () => {
    const result = buildEmailCardPreview({
      subject: "Domain verification",
      htmlBody: "<div>Hi there!</div><style>.x{}</style><script>alert(1)</script><p>DNS is configured.</p>"
    });

    expect(result.preview).toBe("Hi there! DNS is configured.");
  });

  it("hides raw HTML document noise in plain-text previews", () => {
    const result = buildEmailCardPreview({
      subject: "Newsletter",
      textBody: `<!doctype html><html lang="en"><head><title>Noise</title></head><body><p>Saturday Edition</p></body></html>`
    });

    expect(result.preview).toBe("Saturday Edition");
  });

  it("uses the subject when the body is empty", () => {
    const result = buildEmailCardPreview({ subject: "No body" });

    expect(result.preview).toBe("No body");
    expect(result.flags).toEqual([]);
  });
});

describe("stripEmailHtml", () => {
  it("removes style, script, and tags", () => {
    expect(stripEmailHtml("<style>x</style><p>Hello</p><script>bad()</script>")).toBe("  Hello  ");
  });
});

it("does not split an emoji at the preview limit and produce invalid persistence JSON", () => {
  const original = "a".repeat(358) + "😀" + "remaining email text";
  const result = buildEmailCardPreview({ textBody: original });
  expect(result.preview.isWellFormed()).toBe(true);
  expect(result.preview.length).toBeLessThanOrEqual(360);
  expect(result.preview).toBe("a".repeat(358) + "…");
});
