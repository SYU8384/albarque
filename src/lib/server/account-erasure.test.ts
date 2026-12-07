// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listMailAccounts: vi.fn(),
  disconnectMailAccount: vi.fn(),
  disconnectGoogleCalendar: vi.fn(),
  deleteEmailConnector: vi.fn(),
  storageRemove: vi.fn(),
  deleteUser: vi.fn(),
  rowsByTable: new Map<string, Array<Record<string, unknown>>>(),
}));

vi.mock("./mail-accounts", () => ({
  listMailAccounts: mocks.listMailAccounts,
  disconnectMailAccount: mocks.disconnectMailAccount,
}));
vi.mock("./calendar-connector", () => ({
  disconnectGoogleCalendar: mocks.disconnectGoogleCalendar,
}));
vi.mock("./email-connectors", () => ({
  deleteEmailConnector: mocks.deleteEmailConnector,
}));
vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: async () => ({ data: mocks.rowsByTable.get(table) ?? [], error: null }),
      }),
    }),
    storage: {
      from: () => ({
        remove: mocks.storageRemove,
      }),
    },
    auth: {
      admin: {
        deleteUser: mocks.deleteUser,
      },
    },
  }),
}));

import { deleteUserAccount } from "./account-erasure";

describe("deleteUserAccount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rowsByTable.clear();
    mocks.listMailAccounts.mockResolvedValue([{ id: "acc-1" }, { id: "acc-2" }]);
    mocks.disconnectMailAccount.mockResolvedValue(undefined);
    mocks.disconnectGoogleCalendar.mockResolvedValue(undefined);
    mocks.deleteEmailConnector.mockResolvedValue(undefined);
    mocks.storageRemove.mockResolvedValue({ error: null });
    mocks.deleteUser.mockResolvedValue({ error: null });
  });

  it("revokes mail and calendar connectors, deletes storage objects, and deletes the Auth user", async () => {
    mocks.rowsByTable.set("email_attachments", [
      { storage_bucket: "email-attachments", storage_path: "owner/a.pdf" },
    ]);

    mocks.rowsByTable.set("knowledge_files", [{storage_bucket:"knowledge-files",storage_path:"owner/cv"}]);
    await deleteUserAccount("owner");
    expect(mocks.storageRemove).toHaveBeenCalledWith(["owner/cv"]);

    expect(mocks.disconnectMailAccount).toHaveBeenCalledWith("owner", "acc-1", { purgeData: true });
    expect(mocks.disconnectMailAccount).toHaveBeenCalledWith("owner", "acc-2", { purgeData: true });
    expect(mocks.disconnectGoogleCalendar).toHaveBeenCalledWith("owner");
    expect(mocks.storageRemove).toHaveBeenCalledWith(["owner/a.pdf"]);
    expect(mocks.deleteUser).toHaveBeenCalledWith("owner");
  });

  it("leaves the Auth user intact if storage cleanup fails", async () => {
    mocks.rowsByTable.set("email_attachments", [
      { storage_bucket: "email-attachments", storage_path: "owner/a.pdf" },
    ]);
    mocks.storageRemove.mockResolvedValueOnce({ error: { message: "bucket offline" } });

    await expect(deleteUserAccount("owner")).rejects.toThrow("Unable to delete stored files");
    expect(mocks.deleteUser).not.toHaveBeenCalled();
  });
});
