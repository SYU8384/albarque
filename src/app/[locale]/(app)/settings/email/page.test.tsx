import { fireEvent, within } from "@testing-library/react";
vi.mock("@/components/manager-workspace/AiFeatureNotice", () => ({
  useAiCapabilities: () => ({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  AiFeatureNotice: () => null,
}));
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ManagerWorkspaceContext, type ManagerWorkspaceValue } from "@/components/manager-workspace/ManagerWorkspaceProvider";
import { initialWorkspace } from "@/lib/sample-workspace";
import type { EmailLabelSummary, Workspace } from "@/lib/types";
import { EmailSettingsSurface, type EmailSettingsSection } from "./EmailSettingsSurface";
import { mailOAuthMessage } from "@/lib/email-provider-setup";
import { renderWithIntl } from "../../../../../../tests/utils/renderWithIntl";

const navigation = vi.hoisted(() => ({
  params: new URLSearchParams()
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/settings/email/categories",
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => navigation.params
}));

const emptyEmailForms = {
  gmail: {
    fromEmail: "",
    smtpUsername: "",
    smtpPassword: ""
  },
  outlook: {
    fromEmail: "",
    smtpUsername: "",
    smtpPassword: ""
  }
};

const acceptedEmailLearning = {
  settings: { enabled: true, style_enabled: true, policy_accepted_at: "2026-08-23T00:00:00.000Z" },
  profiles: [],
  activities: [],
  observationCount: 0,
  evidence: []
};

const notAcceptedEmailLearning = {
  settings: { enabled: false, style_enabled: false, policy_accepted_at: null },
  profiles: [],
  activities: [],
  observationCount: 0,
  evidence: []
};

type UrlHandler = (input: RequestInfo | URL, init?: RequestInit) => Response | undefined;

function mockFetchWithEmailLearning(
  handlers: UrlHandler[] = [() => undefined],
  emailLearningOverride: UrlHandler = () =>
    new Response(JSON.stringify(acceptedEmailLearning), { status: 200, headers: { "Content-Type": "application/json" } })
) {
  const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/email/learning") {
      return Promise.resolve(emailLearningOverride(input, init));
    }
    for (const handler of handlers) {
      const response = handler(input, init);
      if (response) return Promise.resolve(response);
    }
    return Promise.resolve(new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function makeLabel(overrides: Partial<EmailLabelSummary>): EmailLabelSummary {
  return {
    id: "label-1",
    slug: "label-1",
    name: "Partnerships",
    kind: "custom",
    description: "Sponsor and affiliate messages.",
    routingInstructions: "",
    counterexamples: "",
    applicationMode: "auto",
    status: "active",
    createdBy: "user",
    isPinned: false,
    isHidden: false,
    showInUnfilteredInbox: true,
    ...overrides
  };
}

function makeManagerValue(workspaceOverrides: Partial<Workspace> = {}): ManagerWorkspaceValue {
  const workspace: Workspace = {
    ...initialWorkspace,
    onboardingComplete: true,
    emailRoute: {
      agentEmail: "route@example.com",
      routeKey: "route-key",
      forwardingVerified: true,
      verificationToken: "token"
    },
    ...workspaceOverrides
  };

  return {
    workspace,
    loadedWorkspace: workspace,
    emailStatus: "",
    emailBusy: false,
    emailForms: emptyEmailForms,
    updateEmailForm: vi.fn(),
    saveEmailConnector: vi.fn(),
    disconnectEmailConnector: vi.fn(),
    openEmailWizard: vi.fn()
  } as unknown as ManagerWorkspaceValue;
}

function renderWithManager(value: ManagerWorkspaceValue, section: EmailSettingsSection = "connector") {
  return renderWithIntl(
    <ManagerWorkspaceContext.Provider value={value}>
      <EmailSettingsSurface section={section} />
    </ManagerWorkspaceContext.Provider>,
    { locale: "en" }
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  navigation.params = new URLSearchParams();
  window.history.replaceState(null, "", "/settings/email/categories");
});

describe("Email connector initial loading", () => {
  it.each(["enabled", "disabled", "error"])("waits for account mode before showing connector controls (%s)", async (mode) => {
    let resolveAccounts!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { resolveAccounts = resolve; });
    const fetchMock = vi.fn((input: RequestInfo | URL) => String(input) === "/api/email/accounts"
      ? pending
      : Promise.resolve(new Response("{}", { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);
    renderWithManager(makeManagerValue(), "connector");
    expect(screen.queryByText("Gmail", { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Set up Outlook/i })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Loading email accounts");
    resolveAccounts(new Response(JSON.stringify({ enabled: mode === "enabled", accounts: [] }), { status: mode === "error" ? 500 : 200 }));
    if (mode === "enabled") {
      await screen.findByRole("region", { name: "Email accounts" });
      expect(screen.queryByText("Gmail", { exact: true })).not.toBeInTheDocument();
    } else if (mode === "disabled") {
      await screen.findByText("Gmail", { exact: true });
    } else {
      await screen.findByText("Email accounts could not be loaded.");
      expect(screen.queryByText("Gmail", { exact: true })).not.toBeInTheDocument();
    }
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/email/accounts")).toHaveLength(1);
  });
});
describe("EmailSettingsPage smart labels", () => {
  it("never saves an unresolved account scope into shared defaults", async () => {
    navigation.params = new URLSearchParams("account=11111111-1111-4111-8111-111111111111");
    mockFetchWithEmailLearning();
    const manager = makeManagerValue();
    const patchWorkspaceSettings = vi.fn();
    Object.assign(manager, { patchWorkspaceSettings });
    renderWithManager(manager, "drafting");
    const save = await screen.findByRole("button", { name: /Save preferences/ });
    expect(save).toBeDisabled();
    await userEvent.setup().click(save);
    expect(patchWorkspaceSettings).not.toHaveBeenCalled();
  });
  it("adds Chinese by name and saves the existing language-code format", async () => {
    const user = userEvent.setup();
    mockFetchWithEmailLearning();
    const patchWorkspaceSettings = vi.fn().mockResolvedValue(undefined);
    const manager = makeManagerValue();
    Object.assign(manager, { patchWorkspaceSettings });
    renderWithManager(manager, "drafting");

    await user.type(await screen.findByRole("combobox", { name: "Language to add" }), "Chinese");
    await user.click(screen.getByRole("button", { name: "Add language" }));
    expect(screen.getByRole("combobox", { name: "Signature profile" })).toHaveValue("zh");
    await user.click(screen.getByRole("button", { name: "Save preferences" }));
    expect(patchWorkspaceSettings).toHaveBeenCalledWith({
      emailDraftingPreferences: expect.objectContaining({
        languageOverrides: expect.objectContaining({ zh: expect.objectContaining({ closingPhrase: "此致" }) })
      })
    });
  });

  it("saves email drafting and signature preferences", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetchWithEmailLearning([() => new Response(JSON.stringify({ labels: [], rules: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    })]);
    const patchWorkspaceSettings = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", fetchMock);

    const manager = makeManagerValue({
      emailDraftingPreferences: {
        closingPhrase: "Best",
        signatureName: "Sora",
        tone: "professional",
        fontFamily: "system",
        fontSizePx: 14
      }
    });
    (manager as unknown as { patchWorkspaceSettings: typeof patchWorkspaceSettings }).patchWorkspaceSettings = patchWorkspaceSettings;

    renderWithManager(manager, "drafting");

    expect(await screen.findByRole("heading", { name: "Drafting & signature" })).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Closing phrase"));
    await user.type(screen.getByLabelText("Closing phrase"), "Best wishes");
    await user.clear(screen.getByLabelText("Signature name"));
    await user.type(screen.getByLabelText("Signature name"), "Yuchen");
    await user.selectOptions(screen.getByLabelText("Tone"), "warm");
    await user.selectOptions(screen.getByLabelText("Font"), "georgia");
    await user.clear(screen.getByLabelText("Font size"));
    await user.type(screen.getByLabelText("Font size"), "16");
    await user.click(screen.getByRole("button", { name: /Save preferences/ }));

    await waitFor(() => {
      expect(patchWorkspaceSettings).toHaveBeenCalledWith({
        emailDraftingPreferences: {
          closingPhrase: "Best wishes",
          signatureName: "Yuchen",
          tone: "warm",
          fontFamily: "georgia",
          fontSizePx: 16,
          languageOverrides: {}
        }
      });
    });
  });

  it("creates a simple smart label with explicit automatic matching guidance", async () => {
    const user = userEvent.setup();
    const created = makeLabel({ id: "label-created", slug: "client-leads", name: "Client leads", applicationMode: "auto", status: "active" });
    const fetchMock = mockFetchWithEmailLearning([
      (input, init) => {
        if (String(input).startsWith("/api/email/labels?") && (init?.method === undefined || init?.method === "GET")) {
          return new Response(JSON.stringify({ labels: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        if (String(input) === "/api/email/labels" && (init?.method === undefined || init?.method === "GET")) {
          return new Response(JSON.stringify({ labels: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        if (String(input) === "/api/email/labels" && init?.method === "POST") {
          return new Response(JSON.stringify({ label: created }), {
            status: 201,
            headers: { "Content-Type": "application/json" }
          });
        }
        if (String(input) === "/api/email/labels/label-created/policy" && init?.method === "POST") {
          return new Response(JSON.stringify({ version: {
            id: "policy-1", labelId: "label-created", definition: "Messages from prospective clients asking about paid work", counterexamples: "",
            definitionHash: "hash", compilerVersion: 1, status: "ready", previewStatus: "succeeded", previewTotal: 0, previewCompleted: 0, previewMatched: 0,
            policy: { version: 1, definitionHash: "hash", hardGroups: [], vetoes: [], semanticRemainder: "Prospective clients asking about paid work", explanation: [] }
          } }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (String(input) === "/api/email/labels/proposals/label-created/approve" && init?.method === "PATCH") {
          return new Response(JSON.stringify({ label: { ...created, status: "active" } }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        return undefined;
      }
    ]);

    renderWithManager(makeManagerValue(), "categories");

    await user.click(await screen.findByRole("button", { name: "New category" }));
    expect(await screen.findByLabelText("Name")).toBeInTheDocument();
    expect(screen.queryByText("Email triage")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Name"), "Client leads");
    await user.type(screen.getByLabelText("Definition"), "Messages from prospective clients asking about paid work");
    await user.click(screen.getByRole("button", { name: "Create category" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/email/labels", expect.objectContaining({ method: "POST" }));
    });
    const postCall = fetchMock.mock.calls.find(([input, init]) => String(input) === "/api/email/labels" && init?.method === "POST");
    expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
      name: "Client leads",
      description: "Messages from prospective clients asking about paid work",
      routingInstructions: "Messages from prospective clients asking about paid work",
      status: "proposed"
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/email/labels/label-created/policy", expect.objectContaining({ method: "POST" }));
  });

  it("renders the Gmail sync toggle row so the checkbox sits next to its label, not stacked above it", async () => {
    const fetchMock = mockFetchWithEmailLearning([
      (input) => {
        if (String(input) === "/api/email/connectors") {
          return new Response(JSON.stringify({
            connectors: [{ provider: "gmail", gmailSyncActionsBack: false }]
          }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return undefined;
      }
    ]);

    const workspaceConnectors = initialWorkspace.connectors.map((connector) =>
      connector.kind === "gmail"
        ? {
            ...connector,
            status: "connected" as const,
            email: "linwen@gmail.com",
            emailAuthMethod: "oauth" as const
          }
        : connector
    );
    renderWithManager(makeManagerValue({ connectors: workspaceConnectors }), "connector");

    const checkbox = await screen.findByRole("checkbox", { name: /Mirror supported Albarque actions to Gmail/i });
    expect(checkbox).toBeInTheDocument();

    const label = checkbox.closest("label");
    expect(label).not.toBeNull();
    expect(label).toHaveClass("om-field");
    expect(label).toHaveClass("om-field-inline");
    expect(label).toBe(checkbox.parentElement);

    const labelText = screen.getByText("Mirror supported Albarque actions to Gmail");
    expect(labelText).toBeInTheDocument();
    expect(label).toBe(labelText.parentElement);

    const children = Array.from(label!.children);
    expect(children[0]).toBe(checkbox);
    expect(children[1]).toBe(labelText);
    expect((children[2] as HTMLElement).classList.contains("om-page-help")).toBe(true);
    expect(within(children[2] as HTMLElement).getByRole("button", { name: "About Gmail action sync" })).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.querySelector(".om-banner-warning")).toBeNull();

    // The .om-field class alone makes this a column flex container, which is
    // what produced the "checkbox floating far above the text" bug. Verify the
    // .om-field-inline rule overrides the column direction with a row so the
    // checkbox sits next to the label text. JSDOM doesn't load globals.css in
    // this test, so we read the source file directly and strip comments to
    // avoid matching commented-out rules.
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const cssPath = path.resolve(process.cwd(), "src/app/globals.css");
    const raw = await fs.readFile(cssPath, "utf8");
    const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).toMatch(/(^|[\n;}])\.om-field-inline\s*\{[^}]*flex-direction:\s*row[^}]*\}/);
  });

  it("shows Gmail sync consequences in shared focusable help and dismisses with Escape", async () => {
    const fetchMock = mockFetchWithEmailLearning([
      (input) => {
        if (String(input) === "/api/email/connectors") {
          return new Response(JSON.stringify({
            connectors: [{ provider: "gmail", gmailSyncActionsBack: true }]
          }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return undefined;
      }
    ]);

    const workspaceConnectors = initialWorkspace.connectors.map((connector) =>
      connector.kind === "gmail"
        ? {
            ...connector,
            status: "connected" as const,
            email: "linwen@gmail.com",
            emailAuthMethod: "oauth" as const
          }
        : connector
    );
    renderWithManager(makeManagerValue({ connectors: workspaceConnectors }), "connector");

    await screen.findByRole("checkbox", { name: /Mirror supported Albarque actions to Gmail/i });
    const helpButton = screen.getByRole("button", { name: "About Gmail action sync" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.focus(helpButton);
    const help = screen.getByRole("dialog", { name: "About Gmail action sync" });
    expect(help).toHaveTextContent("including read/unread, archive, trash, spam and star");
    expect(help).toHaveTextContent("Permanent deletion cannot be undone");
    expect(help).not.toHaveTextContent("Reverse any of them");
    fireEvent.keyDown(helpButton, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    expect(document.querySelector(".om-banner-warning")).toBeNull();
  });

  it("explains that connected forwarding providers cannot sync actions back to their original mailbox", async () => {
    mockFetchWithEmailLearning();
    const workspaceConnectors = initialWorkspace.connectors.map((connector) =>
      connector.kind === "outlook"
        ? {
            ...connector,
            status: "connected" as const,
            email: "creator@outlook.com",
            emailAuthMethod: "smtp" as const
          }
        : connector
    );
    renderWithManager(makeManagerValue({ connectors: workspaceConnectors }), "connector");

    expect(await screen.findByText("This connection forwards mail into Albarque. Actions you take here do not sync back to your original email service.")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /Mirror supported Albarque actions to Gmail/i })).not.toBeInTheDocument();
  });

  it("approves proposed custom labels as automatic categories and keeps system topics separate", async () => {
    const user = userEvent.setup();
    const proposed = makeLabel({ id: "label-proposed", slug: "travel-partnership", name: "Travel partnership", status: "proposed", createdBy: "agent" });
    const system = makeLabel({ id: "label-system", slug: "opportunity", name: "Opportunity", kind: "system_topic", createdBy: "system" });
    const fetchMock = mockFetchWithEmailLearning([
      (input, init) => {
        if (String(input).startsWith("/api/email/labels?") && (init?.method === undefined || init?.method === "GET")) {
          return new Response(JSON.stringify({ labels: [proposed, system] }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        if (String(input) === "/api/email/labels" && (init?.method === undefined || init?.method === "GET")) {
          return new Response(JSON.stringify({ labels: [proposed, system] }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        if (String(input) === "/api/email/labels/proposals/label-proposed/approve" && init?.method === "PATCH") {
          return new Response(JSON.stringify({ label: { ...proposed, status: "active", applicationMode: "auto" } }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        if (String(input) === "/api/email/labels/label-proposed/policy" && init?.method === "POST") {
          return new Response(JSON.stringify({ version: {
            id: "policy-proposed", labelId: "label-proposed", definition: proposed.description, counterexamples: "",
            definitionHash: "hash", compilerVersion: 1, status: "ready", previewStatus: "succeeded", previewTotal: 0, previewCompleted: 0, previewMatched: 0,
            policy: { version: 1, definitionHash: "hash", hardGroups: [], vetoes: [], semanticRemainder: proposed.description, explanation: [] }
          } }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        if (String(input).includes("/api/email/labels/label-proposed/policy?versionId=policy-proposed")) {
          return new Response(JSON.stringify({ preview: {
            version: {
              id: "policy-proposed", labelId: "label-proposed", definition: proposed.description, counterexamples: "",
              definitionHash: "hash", compilerVersion: 1, status: "ready", previewStatus: "succeeded", previewTotal: 0, previewCompleted: 0, previewMatched: 0,
              policy: { version: 1, definitionHash: "hash", hardGroups: [], vetoes: [], semanticRemainder: proposed.description, explanation: [] }
            }, boundedTo: { days: 30, messages: 100 }, messages: []
          } }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return undefined;
      }
    ]);

    renderWithManager(makeManagerValue(), "categories");

    expect(await screen.findByText("Travel partnership")).toBeInTheDocument();
    expect(screen.queryByText("Automatic topics")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Travel partnership/ }));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("manageCategory")).toBe("custom:label-proposed"));
    expect(await screen.findByRole("button", { name: /Approve draft/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Approve draft/ }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/email/labels/proposals/label-proposed/approve", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });
    });
    expect(fetchMock).not.toHaveBeenCalledWith("/api/email/labels/label-proposed/policy", expect.anything());
    expect(fetchMock).not.toHaveBeenCalledWith("/api/email/labels/label-proposed", expect.objectContaining({ method: "PATCH" }));
  });
});

describe("Email connector navigation", () => {
  it("returns from the Email connector to the Connectors hub", () => {
    renderWithManager(makeManagerValue(), "connector");

    expect(screen.getByRole("link", { name: /Back to Connectors/i })).toHaveAttribute("href", "/settings/connectors");
  });
});


describe("email OAuth callback feedback", () => {
  it.each(["session_expired", "authorization_failed", "identity_failed", "account_save_failed", "offline_access_required", "configuration_required"].flatMap(outcome => ["en", "zh-CN"].map(locale => ({outcome,locale}))))("renders $outcome callback guidance in $locale", async ({outcome,locale}) => {
    mockFetchWithEmailLearning();
    navigation.params = new URLSearchParams({mail_oauth:outcome});
    renderWithManager(makeManagerValue({localePreference:locale === "zh-CN" ? "zh-CN" : "en"}));
    expect(await screen.findByText(mailOAuthMessage(outcome,locale === "zh-CN"))).toBeInTheDocument();
  });
  it("uses a fixed fallback for an unknown callback value", async () => {
    mockFetchWithEmailLearning();
    navigation.params = new URLSearchParams({mail_oauth:"PRIVATE-PROVIDER-RESPONSE"});
    renderWithManager(makeManagerValue({localePreference:"en"}));
    expect(await screen.findByText(mailOAuthMessage("error",false))).toBeInTheDocument();
    expect(screen.queryByText("PRIVATE-PROVIDER-RESPONSE")).not.toBeInTheDocument();
  });
});
