// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { invokeProductWebTool } from "../product-web-tools";
import { fetchPublicPage } from "../local-web-fetch";
import { discoverHelp } from "./bill-discovery";
import type { ExtensionContext } from "./runtime";

vi.mock("../product-web-tools", () => ({ invokeProductWebTool: vi.fn() }));
vi.mock("../local-web-fetch", () => ({ fetchPublicPage: vi.fn() }));

const context = { today: "2026-12-11", records: { userId: "test-user" } } as ExtensionContext;
beforeEach(() => vi.resetAllMocks());

it("sends only the billing domain and verifies an official help article, ignoring account actions and third-party results", async () => {
  const url = "https://support.billing.com/articles/cancel-your-subscription";
  vi.mocked(invokeProductWebTool).mockResolvedValue({ results: [
    { title: "Cancel your subscription", url: "https://billing.com.evil.com/help/cancel-your-subscription" },
    { title: "Cancel your subscription", url: "https://support.billing.com/actions/cancel" },
    { title: "Cancel your subscription", url },
  ] });
  vi.mocked(fetchPublicPage).mockImplementation(async input => {
    expect(input.allow?.(url)).toBe(true);
    expect(input.allow?.("https://support.billing.com/login")).toBe(false);
    expect(input.allow?.("https://support.billing.com/articles/cancel?token=account")).toBe(false);
    return { url, status: 200, truncated: false, title: "Cancel", text: "To cancel your subscription, go to Settings.", contentType: "text/html" };
  });
  await expect(discoverHelp("billing.com", context)).resolves.toBe(url);
  expect(invokeProductWebTool).toHaveBeenCalledWith(expect.objectContaining({ args: { query: "site:billing.com how to cancel subscription", count: 5 } }));
  expect(fetchPublicPage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url }));
});
