import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ExtensionError } from "@/lib/server/extensions/store";

const mocks = vi.hoisted(() => ({ uninstall: vi.fn(), requireUnlocked: vi.fn() }));
vi.mock("@/lib/server/route-envelope", () => ({
  withRouteAuth: (handler: (user: { id: string }, request: NextRequest, context: unknown) => Promise<Response>) =>
    (request: NextRequest, context: unknown) => handler({ id: "owner" }, request, context),
}));
vi.mock("@/lib/server/extensions/store", async (original) => ({
  ...(await original<typeof import("@/lib/server/extensions/store")>()),
  uninstallExtension: mocks.uninstall,
}));
vi.mock("@/lib/server/extensions/lock", () => ({ requireUnlocked: mocks.requireUnlocked }));
import { DELETE } from "./route";

const remove = (deleteData = false) => DELETE(
  new NextRequest(`https://app.albarque.com/api/extensions/org.albarque.diary${deleteData ? "?deleteData=1" : ""}`, { method: "DELETE" }),
  { params: Promise.resolve({ id: "org.albarque.diary" }) },
);

describe("extension uninstall route", () => {
  beforeEach(() => {
    mocks.uninstall.mockReset().mockResolvedValue(undefined);
    mocks.requireUnlocked.mockReset().mockResolvedValue(null);
  });

  it("uninstalls an open extension, keeping or deleting its data", async () => {
    expect((await remove()).status).toBe(200);
    expect(mocks.uninstall).toHaveBeenLastCalledWith("owner", "org.albarque.diary", false);
    expect((await remove(true)).status).toBe(200);
    expect(mocks.uninstall).toHaveBeenLastCalledWith("owner", "org.albarque.diary", true);
  });

  it.each([false, true])("refuses while the extension is PIN-locked (deleteData %s)", async (deleteData) => {
    mocks.requireUnlocked.mockRejectedValue(new ExtensionError("locked"));
    const response = await remove(deleteData);
    expect(response.status).toBe(423);
    expect(mocks.uninstall).not.toHaveBeenCalled();
  });
});
