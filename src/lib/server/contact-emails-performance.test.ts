// @vitest-environment node
import { expect, it, vi } from "vitest";
import type { WorkspaceContact } from "@/lib/types";
import { hydrateContactEmails } from "./contact-emails";
const m = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], eq: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => {
  const query = { select: () => query, eq: (...args: unknown[]) => { m.eq(...args); return query; }, then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: m.rows, error: null }).then(resolve) };
  return { from: () => query };
} }));
it("hydrates contact identities with linear grouping and retains owner scope and order", async () => {
  let reads = 0;
  m.rows = Array.from({ length: 100 }, (_, index) => ({ id: `identity-${index}`, get contact_id() { reads++; return `contact-${index % 20}`; }, identity_value: `p${index}@example.com`, source: "user_explicit", verified: true }));
  const contacts: WorkspaceContact[] = Array.from({ length: 200 }, (_, index) => ({ id: `contact-${index}`, label: "Person", kind: "client", status: "active", notes: "", updatedAt: "2026-11-08T00:00:00Z" }));
  const result = await hydrateContactEmails("owner", contacts, (await import("./supabase-admin")).createSupabaseAdmin());
  expect(result[0].identities?.map(identity => identity.id)).toEqual(["identity-0", "identity-20", "identity-40", "identity-60", "identity-80"]);
  expect(result[199].identities).toEqual([]);
  expect(m.eq).toHaveBeenCalledWith("user_id", "owner");
  expect(reads).toBeLessThanOrEqual(300);
});
