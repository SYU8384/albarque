import { describe, expect, it } from "vitest";
import { workspaceWithEmailConnectionState } from "./email-workspace-state";
import { initialWorkspace } from "./sample-workspace";

describe("workspaceWithEmailConnectionState", () => {
  it("uses the Gmail OAuth credential state instead of a stale generic connector", () => {
    const workspace = workspaceWithEmailConnectionState(
      {
        ...initialWorkspace,
        connectors: initialWorkspace.connectors.map((connector) =>
          connector.kind === "gmail" ? { ...connector, status: "not_connected" } : connector
        )
      },
      {
        route: {
          agentEmail: "manager@example.com",
          routeKey: "route-key",
          forwardingVerified: false,
          verificationToken: "verification-token"
        },
        connectors: [
          {
            provider: "gmail",
            fromEmail: "creator@gmail.com",
            authMethod: "oauth",
            status: "configured"
          }
        ]
      }
    );

    expect(workspace.connectors.find((connector) => connector.kind === "gmail")).toMatchObject({
      status: "connected",
      email: "creator@gmail.com",
      emailAuthMethod: "oauth"
    });
    expect(workspace.emailRoute?.agentEmail).toBe("manager@example.com");
  });

  it("keeps unconfigured and failed providers unavailable", () => {
    const workspace = workspaceWithEmailConnectionState(initialWorkspace, {
      connectors: [
        { provider: "gmail", status: "verification_failed" },
        { provider: "outlook", status: "not_configured" }
      ]
    });

    expect(workspace.connectors.find((connector) => connector.kind === "gmail")?.status).toBe("needs_review");
    expect(workspace.connectors.find((connector) => connector.kind === "outlook")?.status).toBe("not_connected");
  });

  it("drops the retired Instagram and TikTok placeholders that older workspaces kept", () => {
    const placeholder = { description: "", status: "coming_soon" as const, enabledPermissions: [], availablePermissions: [] };
    const workspace = workspaceWithEmailConnectionState(
      {
        ...initialWorkspace,
        connectors: [
          ...initialWorkspace.connectors,
          { ...placeholder, id: "connector-instagram", kind: "instagram", label: "Instagram" },
          { ...placeholder, id: "connector-tiktok", kind: "tiktok", label: "TikTok" }
        ]
      },
      { connectors: [] }
    );

    expect(workspace.connectors.map((connector) => connector.kind).sort()).toEqual(["gmail", "outlook"]);
  });
});
