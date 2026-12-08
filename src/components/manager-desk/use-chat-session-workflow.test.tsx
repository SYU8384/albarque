import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { ProductTransportProvider } from "@/lib/product-transport/context";
import type { ProductTransport } from "@/lib/product-transport/types";
import type { Workspace } from "@/lib/types";
import { useChatSessionWorkflow } from "./use-chat-session-workflow";
import type { WorkspaceCore } from "./use-workspace-core";

function setup(sessions: Workspace["sessions"]) {
  const patchSessions = vi.fn(async () => new Response("{}"));
  const read = vi.fn(async () => Response.json({ messageCount: 3, doctorWarnings: [] }));
  const transport = { desk: { workspace: { patchSessions, context: { read } } } } as unknown as ProductTransport;
  const core = {
    hydrationRevision: 1,
    workspace: { onboardingComplete: true },
    loadedWorkspace: { sessions } as unknown as Workspace,
    updateWorkspaceState: vi.fn(),
  } as unknown as WorkspaceCore;
  const wrapper = ({ children }: { children: ReactNode }) => <ProductTransportProvider transport={transport}>{children}</ProductTransportProvider>;
  renderHook(() => useChatSessionWorkflow(core), { wrapper });
  return { patchSessions, read };
}

it("doesn't save a chat session the server doesn't have yet", async () => {
  const { patchSessions, read } = setup([]);
  await waitFor(() => expect(read).toHaveBeenCalled());
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(patchSessions).not.toHaveBeenCalled();
});

it("saves the counts of a chat session the server has", async () => {
  const { patchSessions } = setup([{ id: "s1", kind: "continuous_chat" } as Workspace["sessions"][number]]);
  await waitFor(() => expect(patchSessions).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "s1", patch: expect.objectContaining({ messageCount: 3 }) })));
});
