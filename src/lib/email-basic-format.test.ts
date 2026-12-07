import { expect, it } from "vitest";
import { renderBasicEmailFormatting } from "./email-basic-format";

it("renders supported formatting and produces a readable plain-text alternative", () => {
  const source = "**Review _this_**\n\n- First\n- Second\n\n1. One\n2. Two\n\n[Details](<https://example.com/?a=1&b=2>)";
  const result = renderBasicEmailFormatting(source)!;
  expect(result.html).toContain("<strong>Review <em>this</em></strong>");
  expect(result.html).toContain("<ul ");
  expect(result.html).toContain("<ol ");
  expect(result.html).toContain("<li>First</li>");
  expect(result.html).toContain('<a href="https://example.com/?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">Details</a>');
  expect(result.text).toBe("Review this\n\n- First\n- Second\n\n1. One\n2. Two\n\nDetails (https://example.com/?a=1&b=2)");
});

it("escapes raw HTML and leaves unsupported links and images as text", () => {
  const result = renderBasicEmailFormatting("**Safe**\n\n<em>literal</em>\n\n[link](data:text/plain,hello) ![image](https://example.com/image.png)")!;
  expect(result.html).toContain("&lt;em&gt;literal&lt;/em&gt;");
  expect(result.html).not.toMatch(/<a |<img /);
  expect(result.text).toContain("[link](data:text/plain,hello)");
});

it("leaves ordinary text alone", () => {
  expect(renderBasicEmailFormatting("Send details to first_last@example.com.\n#42 stays open.")).toBeUndefined();
});
