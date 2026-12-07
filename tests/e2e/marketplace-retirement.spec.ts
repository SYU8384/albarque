import { expect, test } from "@playwright/test";

test("retired Marketplace pages and API operations return 404", async ({ request }) => {
  for (const path of ["/marketplace", "/ja/marketplace", "/admin/marketplace", "/zh-CN/admin/marketplace"]) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(404);
  }

  for (const path of ["/api/marketplace", "/api/marketplace/discovery", "/api/admin/marketplace"]) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(404);
  }

  const id = "00000000-0000-4000-8000-000000000001";
  for (const [method, path] of [
    ["POST", `/api/marketplace/listings/${id}/submit`],
    ["PATCH", `/api/admin/marketplace/reports/${id}`]
  ]) {
    const response = await request.fetch(path, { method, data: {}, maxRedirects: 0 });
    expect(response.status(), path).toBe(404);
  }
});
