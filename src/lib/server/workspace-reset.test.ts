import { expect, it, vi } from "vitest";
import { resetWorkspaceForUser } from "./workspace-store";

it("uses one owner-scoped transaction and never falls back to partial deletes", async () => {
  const from = vi.fn(() => { throw new Error("Unexpected independent query"); });
  const rpc = vi.fn().mockResolvedValue({ error: { message: "Dependency failure" } });
  await expect(resetWorkspaceForUser("owner", { from, rpc } as never)).rejects.toThrow("Dependency failure");
  expect(rpc).toHaveBeenCalledExactlyOnceWith("om_reset_workspace", { p_user_id: "owner" });
  expect(from).not.toHaveBeenCalled();
});
