import { describe, expect, it } from "vitest";
import { normalizeFullEmailBody } from "./email-body-text";

describe("normalizeFullEmailBody", () => {
  it("prefers text_body over duplicate HTML alternatives", () => {
    expect(normalizeFullEmailBody({
      textBody: "Plain text version",
      htmlBody: "<p>HTML version</p>"
    })).toBe("Plain text version");
  });

  it("converts full HTML emails into readable plain text", () => {
    const body = normalizeFullEmailBody({
      textBody: "",
      htmlBody: `
        <html>
          <head><style>.x{color:red}</style><script>alert("x")</script></head>
          <body>
            <!-- tracking comment -->
            <p>Hello&nbsp;Wen &amp; team</p>
            <div>First line<br>Second line</div>
          </body>
        </html>
      `
    });

    expect(body).toContain("Hello Wen & team");
    expect(body).toContain("First line\nSecond line");
    expect(body).not.toContain("<p>");
    expect(body).not.toContain("alert");
  });

  it("cleans raw HTML-looking plain text while preserving long ticket links", () => {
    const ticketUrl = "https://tickets.example.jp/entry/u001.longtrackingvaluewithmorethan80charactersabcdefghijklmnopqrstuvwxyz1234567890";
    const body = normalizeFullEmailBody({
      textBody: `<!doctype html><html lang="en"><head><title>Noise</title></head><body>
        <p>The Long Read | The Guardian</p>
        ${ticketUrl}
      </body></html>`,
      htmlBody: null
    });

    expect(body).toContain("The Long Read | The Guardian");
    expect(body).toContain(ticketUrl);
    expect(body).not.toContain("[link hidden]");
    expect(body).not.toContain("<!doctype");
    expect(body).not.toContain("<head>");
  });
});
