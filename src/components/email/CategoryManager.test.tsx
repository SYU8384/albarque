vi.mock("@/components/manager-workspace/AiFeatureNotice", () => ({
  useAiCapabilities: () => ({ permitted: mocks.ai, available: mocks.ai, reason: mocks.ai ? "available" : "not_entitled" }),
  AiFeatureNotice: () => null,
}));
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CategoryManager } from "./CategoryManager";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";

const mocks = vi.hoisted(() => ({
  ai: true,
  setInput: vi.fn(),
  locale: "en",
  params: new URLSearchParams("manage=categories"),
  policyDefinition: "Client and account mail"
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/inbox",
  useSearchParams: () => mocks.params
}));

vi.mock("@/components/manager-workspace/ManagerWorkspaceProvider", () => ({
  useManagerWorkspace: () => ({ setInput: mocks.setInput })
}));

const customLabel = {
  id: "label-1",
  slug: "brand-deals",
  name: "Brand deals",
  kind: "custom",
  description: "Commercial partnership mail",
  routingInstructions: "sponsorship and paid collaboration",
  counterexamples: "generic promotions",
  applicationMode: "auto",
  status: "active",
  createdBy: "user",
  isPinned: false,
  isHidden: false
};

function mockFetch() {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/email/labels" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { name: string; description: string; routingInstructions: string; status?: string };
      return new Response(JSON.stringify({ label: { ...customLabel, id: "label-2", name: body.name, description: body.description, routingInstructions: body.routingInstructions, counterexamples: "", status: body.status === "proposed" ? "proposed" : "active", applicationMode: "auto" } }), { status: 201 });
    }
    if (url.endsWith("/policy") && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { definition: string };
      const isDomain = body.definition.includes("hollin.jp");
      return new Response(JSON.stringify({ version: {
        id: "policy-2", labelId: "label-2", definition: body.definition, counterexamples: "",
        definitionHash: "hash", compilerVersion: 1, status: "ready", previewStatus: "succeeded", previewTotal: 4, previewCompleted: 4, previewMatched: 2,
        policy: {
          version: 1, definitionHash: "hash",
          hardGroups: [{ conditions: [{ type: isDomain ? "authenticated_domain_family" : "subject_contains", value: isDomain ? "hollin.jp" : "client" }] }],
          vetoes: [],
          semanticRemainder: isDomain ? null : body.definition,
          explanation: [isDomain ? "Verified hollin.jp mail." : "Generic mail."]
        }
      } }), { status: 200 });
    }
    if (url.includes("/policy?versionId=policy-2")) {
      return new Response(JSON.stringify({ preview: {
        version: {
          id: "policy-2", labelId: "label-2", definition: "Email from hollin.jp", counterexamples: "",
          definitionHash: "hash", compilerVersion: 1, status: "ready", previewStatus: "succeeded", previewTotal: 4, previewCompleted: 4, previewMatched: 2,
          policy: { version: 1, definitionHash: "hash", hardGroups: [{ conditions: [{ type: "authenticated_domain_family", value: "hollin.jp" }] }], vetoes: [], semanticRemainder: null, explanation: ["Verified hollin.jp mail."] }
        },
        boundedTo: { days: 30, messages: 100 },
        messages: [
          { id: "message-1", sender: "Hollin News <news@hollin.jp>", subject: "Faculty update", receivedAt: "2026-07-12T00:00:00.000Z", snippet: "Faculty update snippet.", reason: "Matched." }
        ]
      } }), { status: 200 });
    }
    if (url === "/api/email/labels/proposals/label-2/approve" && init?.method === "PATCH") {
      return new Response(JSON.stringify({ label: { ...customLabel, id: "label-2", name: "Clients", description: "Client and account mail", routingInstructions: "Client and account mail", counterexamples: "", status: "active", applicationMode: "auto", activePolicyVersionId: "policy-2" } }), { status: 200 });
    }
    if (url.endsWith("/policy") && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { definition: string };
      mocks.policyDefinition = body.definition;
      const isDomain = body.definition.includes("hollin.jp");
      return new Response(JSON.stringify({ version: {
        id: "policy-1", labelId: url.includes("label-2") ? "label-2" : "label-1", definition: body.definition, counterexamples: "",
        definitionHash: "hash", compilerVersion: 1, status: "ready", previewStatus: "succeeded", previewTotal: 4, previewCompleted: 4, previewMatched: 2,
        policy: { version: 1, definitionHash: "hash", hardGroups: isDomain ? [{ conditions: [{ type: "authenticated_domain_family", value: "hollin.jp" }] }] : [], vetoes: [], semanticRemainder: isDomain ? null : body.definition, explanation: ["Uses the creator’s category intent."] }
      } }), { status: 200 });
    }
    if (url.includes("/policy?versionId=policy-1")) {
      const isDomain = mocks.policyDefinition.includes("hollin.jp");
      return new Response(JSON.stringify({ preview: {
        version: {
          id: "policy-1", labelId: url.includes("label-2") ? "label-2" : "label-1", definition: mocks.policyDefinition, counterexamples: "",
          definitionHash: "hash", compilerVersion: 1, status: "ready", previewStatus: "succeeded", previewTotal: 4, previewCompleted: 4, previewMatched: 2,
          policy: { version: 1, definitionHash: "hash", hardGroups: isDomain ? [{ conditions: [{ type: "authenticated_domain_family", value: "hollin.jp" }] }] : [], vetoes: [], semanticRemainder: isDomain ? null : mocks.policyDefinition, explanation: ["Uses the creator’s category intent."] }
        },
        boundedTo: { days: 30, messages: 100 },
        messages: [
          { id: "message-1", sender: "Client A", subject: "Project update", receivedAt: "2026-07-12T00:00:00.000Z", snippet: "A recent project update.", reason: "Matched." },
          { id: "message-2", sender: "Client B", subject: "Invoice", receivedAt: "2026-07-11T00:00:00.000Z", snippet: "An invoice for review.", reason: "Matched." }
        ]
      } }), { status: 200 });
    }
    if (url.endsWith("/policy/activate") && init?.method === "POST") {
      return new Response(JSON.stringify({
        version: {
          id: "policy-1", labelId: url.includes("label-2") ? "label-2" : "label-1", definition: mocks.policyDefinition, counterexamples: "", definitionHash: "hash", compilerVersion: 1,
          status: "active", previewStatus: "succeeded", previewTotal: 4, previewCompleted: 4, previewMatched: 2,
          policy: { version: 1, definitionHash: "hash", hardGroups: [], vetoes: [], semanticRemainder: mocks.policyDefinition, explanation: [] }
        },
        label: {
          ...customLabel,
          id: url.includes("label-2") ? "label-2" : "label-1",
          name: url.includes("label-2") ? "Clients" : "Partnerships",
          description: mocks.policyDefinition,
          routingInstructions: mocks.policyDefinition,
          activePolicyVersionId: "policy-1"
        }
      }), { status: 200 });
    }
    if (url === "/api/email/labels/label-2/apply-preview" && init?.method === "POST") {
      return new Response(JSON.stringify({ result: { applied: 1, appliedMessageIds: ["message-1"], skipped: 0 } }), { status: 200 });
    }
    if (url === "/api/email/labels/label-2/preview" && init?.method === "POST") {
      return new Response(JSON.stringify({ preview: {
        scanned: 4, matched: 2, definition: "Client and account mail", boundedTo: { days: 30 },
        messages: [
          { id: "message-1", sender: "Client A", subject: "Project update", receivedAt: "2026-07-12T00:00:00.000Z", snippet: "A recent project update." },
          { id: "message-2", sender: "Client B", subject: "Invoice", receivedAt: "2026-07-11T00:00:00.000Z", snippet: "An invoice for review." }
        ]
      } }), { status: 200 });
    }
    if (url.endsWith("/refinements?status=pending")) {
      return new Response(JSON.stringify({ proposals: [] }), { status: 200 });
    }
    if (url === "/api/email/labels/label-1/refinements" && init?.method === "POST") {
      return new Response(JSON.stringify({ proposal: {
        id: "proposal-1", labelId: "label-1", plainLanguageChanges: ["Exclude alumni newsletters."],
        definitionPatch: { counterexamples: "Alumni newsletters" }, ruleChanges: [],
        sourceMessageChange: { action: "none", reason: "No source email." }, warnings: [], status: "pending",
        preview: { scanned: 4, boundedTo: { days: 30, messages: 100, sample: 20 }, changes: [] }
      } }), { status: 201 });
    }
    if (url === "/api/email/labels/label-1/refinements/proposal-1/approve" && init?.method === "PATCH") {
      return new Response(JSON.stringify({ proposal: {
        id: "proposal-1", labelId: "label-1", plainLanguageChanges: ["Exclude alumni newsletters."],
        definitionPatch: { counterexamples: "Alumni newsletters" }, ruleChanges: [],
        sourceMessageChange: { action: "none", reason: "No source email." }, warnings: [], status: "approved"
      } }), { status: 200 });
    }
    if (url.startsWith("/api/email/labels?managerCache=")) {
      return new Response(JSON.stringify({ labels: [customLabel] }), { status: 200 });
    }
    if (url.startsWith("/api/email/category-manager-config?managerCache=")) {
      return new Response(JSON.stringify({ rules: [], ruleSets: [] }), { status: 200 });
    }
    if (url === "/api/email/labels/label-1" && init?.method === "DELETE") {
      return new Response(JSON.stringify({ label: { ...customLabel, status: "archived" } }), { status: 200 });
    }
    if (url === "/api/email/labels/label-1" && init?.method === "PATCH") {
      const body = JSON.parse(String(init.body)) as { routingInstructions?: string };
      mocks.policyDefinition = body.routingInstructions ?? mocks.policyDefinition;
      return new Response(JSON.stringify({
        label: {
          ...customLabel,
          name: "Partnerships",
          activePolicyVersionId: "policy-active",
          pendingPolicyVersionId: "policy-1"
        },
        pendingVersion: {
          id: "policy-1", labelId: "label-1", definition: "Paid collaborations", counterexamples: "generic promotions",
          definitionHash: "hash", compilerVersion: 2, status: "ready", previewStatus: "succeeded",
          previewTotal: 4, previewCompleted: 4, previewMatched: 2,
          policy: { version: 1, definitionHash: "hash", hardGroups: [], vetoes: [], semanticRemainder: "Paid collaborations", explanation: [] }
        }
      }), { status: 200 });
    }
    if (url === "/api/email/triage-rule-proposals" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { instruction: string; target: unknown };
      return new Response(JSON.stringify({ proposal: {
        originalIntent: body.instruction,
        target: body.target,
        groups: [{ conditions: [{ matchType: "subject_contains", matchValue: "都市分析入門" }] }],
        summary: "Mail mentioning 都市分析入門 follows the selected workflow.",
        warnings: []
      } }), { status: 200 });
    }

    if (url === "/api/email/triage-rule-sets" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { groups: Array<{ conditions: Array<{ matchType: string; matchValue: string }> }>; target: unknown; scopeLabelId?: string; originalIntent?: string };
      return new Response(JSON.stringify({ ruleSet: {
        id: "set-2",
        groups: body.groups,
        target: body.target,
        scopeLabelId: body.scopeLabelId,
        originalIntent: body.originalIntent,
        source: "user_explicit",
        enabled: true,
        matchCount: 0
      } }), { status: 201 });
    }
    if (url === "/api/email/triage-rule-sets") {
      return new Response(JSON.stringify({ ruleSets: [] }), { status: 200 });
    }
    if (url === "/api/email/triage-rule-sets/preview" && init?.method === "POST") {
      return new Response(JSON.stringify({ preview: { id: "preview-1", status: "succeeded", total: 3, completed: 3, matched: 3, failed: 0 } }), { status: 202 });
    }

    if (url === "/api/email/triage-rules" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { condition: { type: string; value: string }; target: unknown };
      return new Response(JSON.stringify({ rule: {
        id: "rule-2",
        matchType: body.condition.type,
        matchValue: body.condition.value,
        action: "always_spam",
        target: body.target,
        source: "user_explicit",
        enabled: true,
        matchCount: 0
      } }), { status: 201 });
    }
    if (url === "/api/email/triage-rules") {
      return new Response(JSON.stringify({
        rules: [{
          id: "rule-1",
          matchType: "authenticated_domain",
          matchValue: "partner.example",
          action: "assign_category",
          target: { kind: "category", labelId: "label-1" },
          targetLabelId: "label-1",
          targetLabelName: "Brand deals",
          source: "user_explicit",
          enabled: true,
          matchCount: 4
        }]
      }), { status: 200 });
    }
    if (url === "/api/email/triage-rules/preview" && init?.method === "POST") {
      return new Response(JSON.stringify({ preview: { matched: 3 } }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  }));
}

describe("CategoryManager", () => {
  beforeEach(() => {
    mocks.ai = true;
    mocks.setInput.mockReset();
    mocks.locale = "en";
    mocks.params = new URLSearchParams("manage=categories");
    mocks.policyDefinition = "Client and account mail";
    window.history.replaceState(null, "", "/inbox?manage=categories");
    localStorage.clear();
    mockFetch();
  });

  it("shows one creation action with Categories first and Workflows folded", async () => {
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });

    const categories = await screen.findByText("Categories & Rules");
    const workflows = screen.getByText("Mail status rules");
    expect(categories.compareDocumentPosition(workflows) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("Brand deals")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "New category" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: /Mail status/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Advanced")).not.toBeInTheDocument();
    expect(screen.queryByText("Automatic topics")).not.toBeInTheDocument();
    expect(screen.queryByText("1/1")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Mail status/ }));
    expect(screen.getByText("Needs action")).toBeInTheDocument();
  });

  it("opens the URL-backed creation screen with labeled fields and trimmed validation", async () => {
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    const trigger = await screen.findByRole("button", { name: "New category" });
    fireEvent.click(trigger);

    await waitFor(() => expect(new URLSearchParams(window.location.search).get("manageCategory")).toBe("new"));
    const name = screen.getByLabelText("Name");
    const definition = screen.getByLabelText("Definition");
    await waitFor(() => expect(name).toHaveFocus());
    expect(screen.queryByRole("button", { name: "New category" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create category" })).toBeDisabled();
    fireEvent.change(name, { target: { value: "  Clients  " } });
    fireEvent.change(definition, { target: { value: "   " } });
    expect(screen.getByRole("button", { name: "Create category" })).toBeDisabled();
    fireEvent.change(definition, { target: { value: "Client and account mail" } });
    expect(screen.getByRole("button", { name: "Create category" })).toBeEnabled();
  });

  it("uses one warm empty-state creation action when no custom categories exist", async () => {
    const originalFetch = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("/api/email/labels?managerCache=") && !init?.method) {
        return new Response(JSON.stringify({ labels: [] }), { status: 200 });
      }
      return originalFetch(input, init);
    }));
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });

    expect(await screen.findByText("No custom categories yet. Create one to start sorting email into a dedicated bucket.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "New category" })).toHaveLength(1);
  });

  it("keeps entered text after a failed create and prevents duplicate requests while busy", async () => {
    const originalFetch = fetch;
    let resolvePost: ((response: Response) => void) | undefined;
    const pendingPost = new Promise<Response>((resolve) => { resolvePost = resolve; });
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/email/labels" && init?.method === "POST") return pendingPost;
      return originalFetch(input, init);
    }));
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    fireEvent.click(await screen.findByRole("button", { name: "New category" }));
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Clients" } });
    fireEvent.change(screen.getByLabelText("Definition"), { target: { value: "Client mail" } });

    const create = screen.getByRole("button", { name: "Create category" });
    fireEvent.click(create);
    expect(await screen.findByRole("button", { name: "Creating..." })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Creating..." }));
    expect(vi.mocked(fetch).mock.calls.filter(([input, init]) => String(input) === "/api/email/labels" && init?.method === "POST")).toHaveLength(1);
    resolvePost?.(new Response(JSON.stringify({ error: "Name already exists" }), { status: 409 }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Name already exists");
    expect(screen.getByLabelText("Name")).toHaveValue("Clients");
    expect(screen.getByLabelText("Definition")).toHaveValue("Client mail");
  });

  it("exits a blank draft immediately and returns focus to the initiating action", async () => {
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    fireEvent.click(await screen.findByRole("button", { name: "New category" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    const trigger = await screen.findByRole("button", { name: "New category" });
    expect(screen.queryByText("Discard this draft?")).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("guards dirty Back, Close, Escape, and overlay exits with the shared discard dialog", async () => {
    const onClose = vi.fn();
    renderWithIntl(<CategoryManager variant="sheet" open onClose={onClose} />, { locale: "en" });
    fireEvent.click(await screen.findByRole("button", { name: "New category" }));
    const name = await screen.findByLabelText("Name");
    fireEvent.change(name, { target: { value: "Clients" } });

    fireEvent.click(screen.getByRole("button", { name: "Back to Categories & Rules" }));
    expect(await screen.findByText("Discard this draft?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(name).toHaveValue("Clients");

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(await screen.findByText("Discard this draft?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(await screen.findByText("Discard this draft?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));

    const overlay = document.querySelector(".om-category-manager-overlay");
    expect(overlay).not.toBeNull();
    fireEvent.mouseDown(overlay!);
    expect(await screen.findByText("Discard this draft?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Discard draft" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it("guards browser Back and beforeunload only while a creation draft is dirty", async () => {
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    fireEvent.click(await screen.findByRole("button", { name: "New category" }));
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Clients" } });

    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    window.history.back();
    expect(await screen.findByText("Discard this draft?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByLabelText("Name")).toHaveValue("Clients");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard draft" }));
    await screen.findByText("Brand deals");
  });

  it("opens a customized category inside the mounted sheet through client history", async () => {
    window.history.replaceState(null, "", "/inbox?manage=categories");
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });

    fireEvent.click(await screen.findByRole("button", { name: /Brand deals/ }));

    expect(screen.queryByLabelText("Loading\u2026")).not.toBeInTheDocument();
    expect(screen.getByDisplayValue("Brand deals")).toBeInTheDocument();
    expect(await screen.findByDisplayValue("Brand deals")).toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).get("manageCategory")).toBe("custom:label-1");
  });

  it("reviews a mailing-list routing draft without saving until approval", async () => {
    mocks.params = new URLSearchParams({ manage: "categories", manageCategory: "workflow:fyi", manageRule: "new", ruleMatch: "list_id", ruleValue: "promotions.example.com" });
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    expect(await screen.findByRole("region", { name: "Proposed rule" })).toHaveTextContent("promotions.example.com");
    expect(screen.getByRole("button", { name: "Edit conditions" })).toBeEnabled();
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url) === "/api/email/triage-rule-sets" && init?.method === "POST")).toBe(false);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url) === "/api/email/triage-rule-proposals")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Approve rule" }));
    await waitFor(() => {
      const call = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url) === "/api/email/triage-rule-sets" && init?.method === "POST");
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ target: { kind: "workflow", view: "fyi" }, groups: [{ conditions: [{ matchType: "list_id", matchValue: "promotions.example.com" }] }] });
    });
  });

  it("keeps the full description when previewing meaning and separates manual setup", async () => {
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    fireEvent.click(await screen.findByRole("button", { name: "New category" }));
    const definition = "GitHub mail about my repo albarque";
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "GitHub" } });
    fireEvent.change(screen.getByLabelText("Definition"), { target: { value: definition } });
    fireEvent.click(screen.getByLabelText("Set conditions"));
    expect(screen.getByRole("option", { name: "From domain + subdomains" })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Add by hand"));
    expect(screen.queryByLabelText("Condition")).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Describe with AI"));
    fireEvent.click(screen.getByLabelText("Use AI to judge each email by meaning"));
    fireEvent.click(screen.getByRole("button", { name: "Preview by meaning" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels/label-2/policy", expect.objectContaining({
      body: expect.stringContaining(JSON.stringify({ kind: "semantic", value: definition }))
    })));
  });

  it("uses the entered intent for a category meaning rule and requires a preview", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1");
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    fireEvent.click(await screen.findByRole("button", { name: "Add rule" }));
    const intent = "Waseda professors including personal addresses";
    fireEvent.change(screen.getByLabelText("Describe the messages to match"), { target: { value: intent } });
    fireEvent.click(screen.getByRole("button", { name: "Match by meaning" }));
    expect(screen.getByLabelText("Describe the messages to match")).toHaveValue(intent);
    expect(screen.getByRole("button", { name: "Approve rule" })).toBeDisabled();
  });

  it("authors an additive category rule without requiring a workflow", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1");
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });

    expect(await screen.findByDisplayValue("Brand deals")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add rule" }));

    expect(screen.getByRole("button", { name: "Suggest rule" })).toBeInTheDocument();
    expect(screen.queryByDisplayValue("Brand deals")).not.toBeInTheDocument();
    await screen.findByRole("button", { name: "Suggest rule" });
    expect(screen.queryByText(/Only for Brand deals mail/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit conditions" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Send to")).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Also set mail status" })).not.toBeChecked();
    fireEvent.change(screen.getByLabelText("Describe the messages to match"), { target: { value: "all email about 都市分析入門" } });
    fireEvent.click(screen.getByRole("button", { name: "Suggest rule" }));

    expect(await screen.findByRole("region", { name: "Proposed rule" })).toHaveTextContent("If the subject contains 都市分析入門, add the email to Brand deals. Continue reviewing each email individually.");
    expect(screen.getByText("Add to Brand deals")).toBeInTheDocument();
    expect(screen.getByText("Let each email be triaged individually")).toBeInTheDocument();
    expect(screen.queryByText("Case-insensitive substring match on the subject line.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit conditions" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Approve rule" }));
    expect(await screen.findByRole("region", { name: "Saved rule" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Value")).not.toBeInTheDocument();
    await waitFor(() => {
      const call = vi.mocked(fetch).mock.calls.find(([input, init]) => String(input) === "/api/email/triage-rule-sets" && init?.method === "POST");
      expect(call).toBeDefined();
      const body = JSON.parse(String(call?.[1]?.body));
      expect(body).toMatchObject({
        groups: [{ conditions: [{ matchType: "subject_contains", matchValue: "都市分析入門" }] }],
        target: { kind: "category", labelId: "label-1" },
        originalIntent: "all email about 都市分析入門"
      });
    });
  });
  it("retains the description and workflow choice when toggling the optional override", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1&manageRule=new");
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    const description = await screen.findByLabelText("Describe the messages to match");
    fireEvent.change(description, { target: { value: "emails from wenlinalt@gmail.com" } });
    const override = screen.getByRole("checkbox", { name: "Also set mail status" });
    expect(override).not.toBeChecked();
    fireEvent.click(override);
    fireEvent.change(screen.getByLabelText("Send to"), { target: { value: "suggestions" } });
    fireEvent.click(override);
    expect(screen.queryByLabelText("Send to")).not.toBeInTheDocument();
    expect(description).toHaveValue("emails from wenlinalt@gmail.com");
    fireEvent.click(override);
    expect(screen.getByLabelText("Send to")).toHaveValue("suggestions");
    fireEvent.click(screen.getByRole("button", { name: "Suggest rule" }));
    await screen.findByRole("region", { name: "Proposed rule" });
    fireEvent.click(screen.getByRole("button", { name: "Approve rule" }));
    await waitFor(() => {
      const call = vi.mocked(fetch).mock.calls.find(([input, init]) => String(input) === "/api/email/triage-rule-sets" && init?.method === "POST");
      const body = JSON.parse(String(call?.[1]?.body));
      expect(body.target).toEqual({ kind: "category", labelId: "label-1", workflowView: "suggestions" });
      expect(body.scopeLabelId).toBeUndefined();
    });
  });

  it("keeps proposal cautions collapsed in keyboard-accessible rule details", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1");
    const originalFetch = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/email/triage-rule-proposals" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { instruction: string; target: unknown };
        return new Response(JSON.stringify({ proposal: {
          originalIntent: body.instruction,
          target: body.target,
          groups: [{ conditions: [{ matchType: "subject_contains", matchValue: "course" }] }],
          summary: "Course mail follows the selected workflow.",
          warnings: [
            "Subject matching can include a passing mention.",
            "No sender refinement is included."
          ]
        } }), { status: 200 });
      }
      return originalFetch(input, init);
    }));
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });

    expect(await screen.findByDisplayValue("Brand deals")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add rule" }));

    await screen.findByRole("button", { name: "Suggest rule" });
    fireEvent.change(screen.getByLabelText("Describe the messages to match"), { target: { value: "course mail" } });
    fireEvent.click(screen.getByRole("button", { name: "Suggest rule" }));

    expect(await screen.findByRole("region", { name: "Proposed rule" })).toBeInTheDocument();
    expect(screen.queryByText(/Review the conditions and explanations/)).not.toBeInTheDocument();
    const details = screen.getByText("Warnings (2)").closest("details");
    expect(details).not.toHaveAttribute("open");
    fireEvent.click(screen.getByText("Warnings (2)"));
    expect(details).toHaveAttribute("open");
    expect(screen.getByText("Subject matching can include a passing mention.")).toBeInTheDocument();
  });

  it("returns from condition editing to the proposal while preserving draft edits", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1&manageRule=new");
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });

    await screen.findByRole("button", { name: "Suggest rule" });
    fireEvent.change(screen.getByLabelText("Describe the messages to match"), { target: { value: "course mail" } });
    fireEvent.click(screen.getByRole("button", { name: "Suggest rule" }));

    fireEvent.click(await screen.findByRole("button", { name: "Edit conditions" }));
    fireEvent.change(screen.getByDisplayValue("都市分析入門"), { target: { value: "final exam" } });
    fireEvent.click(screen.getByRole("button", { name: "Back to proposal" }));

    expect(await screen.findByRole("region", { name: "Proposed rule" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Proposed rule" })).toHaveTextContent("If the subject contains final exam, add the email to Brand deals.");
    expect(screen.getByText(/containsIgnoreCase\(subject\(email\), "final exam"\)/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Back to proposal" })).not.toBeInTheDocument();
  });


  it("keeps scope and destination through natural-language revision and grouped manual edits", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1&manageRule=new");
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });

    await screen.findByRole("button", { name: "Suggest rule" });
    fireEvent.change(screen.getByLabelText("Describe the messages to match"), { target: { value: "course mail" } });
    fireEvent.click(screen.getByRole("button", { name: "Suggest rule" }));
    await screen.findByRole("region", { name: "Proposed rule" });

    fireEvent.change(screen.getByLabelText("Change the rule"), { target: { value: "also require final exam mail" } });
    fireEvent.click(screen.getByRole("button", { name: "Update draft" }));

    await waitFor(() => {
      const proposalCalls = vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === "/api/email/triage-rule-proposals");
      expect(proposalCalls).toHaveLength(2);
      const body = JSON.parse(String(proposalCalls[1][1]?.body));
      expect(body).toMatchObject({
        instruction: "also require final exam mail",
        target: { kind: "category", labelId: "label-1" },
        currentProposal: {
          groups: [{ conditions: [{ matchType: "subject_contains", matchValue: "都市分析入門" }] }],
          target: { kind: "category", labelId: "label-1" }
        }
      });
    });

    fireEvent.click(await screen.findByRole("button", { name: "Edit conditions" }));
    fireEvent.click(screen.getByRole("button", { name: "Add condition" }));
    const conditionInputs = screen.getAllByPlaceholderText("collaboration");
    fireEvent.change(conditionInputs[1], { target: { value: "final exam" } });
    fireEvent.click(screen.getByRole("button", { name: "Add OR group" }));
    const afterGroupInputs = screen.getAllByPlaceholderText("collaboration");
    fireEvent.change(afterGroupInputs[2], { target: { value: "seminar" } });

    const groupSelectors = screen.getAllByLabelText("Match group");
    fireEvent.change(groupSelectors[1], { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Approve rule" }));

    await waitFor(() => {
      const saveCall = vi.mocked(fetch).mock.calls.find(([input, init]) => String(input) === "/api/email/triage-rule-sets" && init?.method === "POST");
      const body = JSON.parse(String(saveCall?.[1]?.body));
      expect(body).toMatchObject({
        target: { kind: "category", labelId: "label-1" },
        groups: [
          { conditions: [{ matchType: "subject_contains", matchValue: "都市分析入門" }] },
          { conditions: [
            { matchType: "subject_contains", matchValue: "seminar" },
            { matchType: "subject_contains", matchValue: "final exam" }
          ] }
        ]
      });
    });
  });


  it("polls a newly compiling category until its saved version is ready", async () => {
    const defaultFetch = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/email/labels/label-2/policy" && init?.method === "POST") {
        return new Response(JSON.stringify({ version: {
          id: "policy-2", labelId: "label-2", definition: "Client and account mail", counterexamples: "",
          definitionHash: "hash", compilerVersion: 1, status: "compiling", previewStatus: "pending", previewTotal: 0, previewCompleted: 0, previewMatched: 0,
          policy: null
        } }), { status: 202 });
      }
      return defaultFetch(input, init);
    }));

    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    fireEvent.click(await screen.findByRole("button", { name: "New category" }));
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Clients" } });
    fireEvent.change(screen.getByLabelText("Definition"), { target: { value: "Client and account mail" } });
    fireEvent.click(screen.getByRole("button", { name: "Create category" }));

    expect(await screen.findByText(/Compiling policy/)).toBeInTheDocument();
    expect(await screen.findByText("Verified hollin.jp mail.", {}, { timeout: 3_000 })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/email/labels/label-2/policy?versionId=policy-2");
  });

  it("creates a category through the confirm gate and only activates after approval", async () => {
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    await screen.findByText("Brand deals");

    fireEvent.click(screen.getByRole("button", { name: "New category" }));
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Clients" } });
    fireEvent.change(screen.getByLabelText("Definition"), { target: { value: "Client and account mail" } });
    fireEvent.click(screen.getByRole("button", { name: "Create category" }));

    await waitFor(() => expect(new URLSearchParams(window.location.search).get("manageCategory")).toBe("custom:label-2"));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        name: "Clients",
        description: "Client and account mail",
        routingInstructions: "Client and account mail",
        status: "proposed"
      })
    })));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels/label-2/policy", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ definition: "Client and account mail", expectedPendingVersionId: null })
    })));

    expect(await screen.findByRole("heading", { name: "Confirm category policy" })).toBeInTheDocument();
    expect(screen.getByText("Subject contains client")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Activate" }));

    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels/proposals/label-2/approve", expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ policyVersionId: "policy-2" })
    })));

    expect(await screen.findByDisplayValue("Clients")).toBeInTheDocument();
    expect(screen.getByText("Category ready")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Not now" })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Review recent emails" }));
    expect(await screen.findByText("2 of 4 recent emails already match")).toBeInTheDocument();
    expect(screen.getByText("Client A")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Client A/i })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Client B/i })).toBeChecked();
    expect(screen.getByRole("button", { name: "Apply to 2 emails" })).toBeEnabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /Client B/i }));
    fireEvent.click(screen.getByRole("button", { name: "Apply to 1 email" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels/label-2/apply-preview", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ messageIds: ["message-1"], definition: "Client and account mail" })
    })));
  });

  it("lets the user answer a category clarification and recompile", async () => {
    const originalFetch = globalThis.fetch;
    let policyRequests = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/email/labels/label-2/policy" && init?.method === "POST") {
        policyRequests += 1;
        if (policyRequests === 1) {
          const body = JSON.parse(String(init.body)) as { definition: string };
          return new Response(JSON.stringify({ version: {
            id: "policy-clarify", labelId: "label-2", definition: body.definition, counterexamples: "",
            definitionHash: "hash", compilerVersion: 2, status: "failed", previewStatus: "failed",
            previewTotal: 0, previewCompleted: 0, previewMatched: 0,
            failureCode: "clarification_required",
            clarification: "Should this include only mail sent by GitHub, or any mail about GitHub?",
            clarificationOptions: ["Only mail sent by GitHub", "Any mail about GitHub"]
          } }), { status: 200 });
        }
      }
      return originalFetch(input, init);
    }));

    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    fireEvent.click(await screen.findByRole("button", { name: "New category" }));
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "GitHub" } });
    fireEvent.change(screen.getByLabelText("Definition"), { target: { value: "GitHub mail" } });
    fireEvent.click(screen.getByRole("button", { name: "Create category" }));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(await screen.findByText("Should this include only mail sent by GitHub, or any mail about GitHub?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Only mail sent by GitHub" }));
    expect(screen.getByRole("button", { name: "Only mail sent by GitHub" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Any mail about GitHub" })).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels/label-2/policy", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        definition: "GitHub mail\n\nClarification answer: Only mail sent by GitHub",
        counterexamples: "",
        expectedPendingVersionId: "policy-clarify"
      })
    })));
    expect(policyRequests).toBe(2);
    expect(await screen.findByRole("button", { name: "Activate" })).toBeEnabled();
  });

  it("turns a fallback clarification into a direct verified-domain policy without retrying AI", async () => {
    const originalFetch = globalThis.fetch;
    let policyRequests = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/email/labels/label-2/policy/suggestions" && init?.method === "POST") {
        return new Response(JSON.stringify({ suggestions: [{
          kind: "authenticated_domain_family", value: "github.com", matchCount: 2, senderExamples: ["notifications@github.com"]
        }] }), { status: 200 });
      }
      if (String(input) === "/api/email/labels/label-2/policy" && init?.method === "POST") {
        policyRequests += 1;
        const body = JSON.parse(String(init.body)) as { definition: string };
        if (policyRequests === 1) return new Response(JSON.stringify({ version: {
          id: "policy-runtime", labelId: "label-2", definition: body.definition, counterexamples: "", definitionHash: "hash", compilerVersion: 2,
          status: "failed", previewStatus: "failed", previewTotal: 0, previewCompleted: 0, previewMatched: 0,
          failureCode: "runtime_contract_failure", clarification: "Albarque could not complete this interpretation. Retry interpretation or edit the description."
        } }), { status: 200 });
      }
      return originalFetch(input, init);
    }));

    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    fireEvent.click(await screen.findByRole("button", { name: "New category" }));
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "GitHub" } });
    fireEvent.change(screen.getByLabelText("Definition"), { target: { value: "GitHub mail" } });
    fireEvent.click(screen.getByRole("button", { name: "Create category" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Use github.com" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use github.com" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels/label-2/policy", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        definition: "GitHub mail",
        counterexamples: "",
        expectedPendingVersionId: "policy-runtime",
        directPolicy: { kind: "authenticated_domain_family", value: "github.com" }
      })
    })));
    expect(policyRequests).toBe(2);
  });

  function stubWasedaClarification(definitionSuffix = "") {
    const originalFetch = globalThis.fetch;
    const state = { policyRequests: 0 };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/email/labels/label-2/policy/suggestions" && init?.method === "POST") {
        return new Response(JSON.stringify({ suggestions: [{
          kind: "authenticated_domain_family", value: "waseda.jp", matchCount: 3, senderExamples: ["office@waseda.jp"]
        }] }), { status: 200 });
      }
      if (String(input) === "/api/email/labels/label-2/policy" && init?.method === "POST") {
        state.policyRequests += 1;
        const body = JSON.parse(String(init.body)) as { definition: string };
        if (state.policyRequests === 1) return new Response(JSON.stringify({ version: {
          id: "policy-waseda", labelId: "label-2", definition: body.definition + definitionSuffix, counterexamples: "", definitionHash: "hash", compilerVersion: 2,
          status: "failed", previewStatus: "failed", previewTotal: 0, previewCompleted: 0, previewMatched: 0,
          failureCode: "clarification_required",
          clarification: "The category definition produced unsupported or ambiguous Boolean logic. Please simplify it.",
          clarificationOptions: []
        } }), { status: 200 });
      }
      return originalFetch(input, init);
    }));
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    return state;
  }

  async function createWaseda() {
    fireEvent.click(await screen.findByRole("button", { name: "New category" }));
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Waseda" } });
    fireEvent.change(screen.getByLabelText("Definition"), { target: { value: "Waseda" } });
    fireEvent.click(screen.getByRole("button", { name: "Create category" }));
    expect(await screen.findByRole("button", { name: "Match anything mentioning Waseda" })).toBeInTheDocument();
  }

  it("can recover a failed interpretation with the whole description and the same pending version", async () => {
    stubWasedaClarification();
    await createWaseda();
    fireEvent.click(screen.getByRole("button", { name: "Preview by meaning" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels/label-2/policy", expect.objectContaining({
      body: JSON.stringify({ definition: "Waseda", counterexamples: "", expectedPendingVersionId: "policy-waseda",
        directPolicy: { kind: "semantic", value: "Waseda" } })
    })));
  });

  it("turns the built-in 'mentioning' option into a direct text rule without another AI round", async () => {
    const state = stubWasedaClarification();
    await createWaseda();
    fireEvent.click(screen.getByRole("button", { name: "Match anything mentioning Waseda" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels/label-2/policy", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        definition: "Waseda",
        counterexamples: "",
        expectedPendingVersionId: "policy-waseda",
        directPolicy: { kind: "text_contains", value: "Waseda" }
      })
    })));
    expect(state.policyRequests).toBe(2);
  });

  it("turns the built-in 'from' option into a sender-domain pick instead of another AI round", async () => {
    const state = stubWasedaClarification();
    await createWaseda();
    fireEvent.click(screen.getByRole("button", { name: "Only match if the email is from Waseda" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("Pick the sender domain for Waseda: use a suggestion or type it, then save.")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Sender domain" })).toBeChecked();
    fireEvent.click(await screen.findByRole("button", { name: "Use waseda.jp" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels/label-2/policy", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        definition: "Waseda",
        counterexamples: "",
        expectedPendingVersionId: "policy-waseda",
        directPolicy: { kind: "authenticated_domain_family", value: "waseda.jp" }
      })
    })));
    expect(state.policyRequests).toBe(2);
  });

  it("offers a direct rule once an answered clarification fails again", async () => {
    stubWasedaClarification("\n\nClarification answer: Waseda University mail");
    await createWaseda();
    expect(await screen.findByText("Alba still couldn't turn your answer into a rule. Set a direct match instead, or edit the description.")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Use waseda.jp" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save direct match" })).toBeInTheDocument();
  });

  it("keeps custom category editing simple and confirms a replacement before activation", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1");
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });

    expect(await screen.findByDisplayValue("Brand deals")).toBeInTheDocument();
    expect(screen.queryByText("Advanced matching")).not.toBeInTheDocument();
    expect(screen.queryByText("What should not match?")).not.toBeInTheDocument();
    expect(screen.queryByText("Semantic matching")).not.toBeInTheDocument();
    expect(screen.queryByText("Default priority")).not.toBeInTheDocument();
    expect(screen.queryByText("Visible in Inbox filters")).not.toBeInTheDocument();
    expect(screen.queryByText("Pinned")).not.toBeInTheDocument();
    expect(screen.queryByText("Exact conditions")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Details" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Matching quality" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Additional triage rules" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Existing mail" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Archive" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refine this category" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review recent emails" })).toBeInTheDocument();

    fireEvent.change(screen.getByDisplayValue("Brand deals"), { target: { value: "Partnerships" } });
    fireEvent.change(screen.getByDisplayValue("sponsorship and paid collaboration"), { target: { value: "Paid collaborations" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels/label-1", expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({
        name: "Partnerships",
        description: "Paid collaborations",
        routingInstructions: "Paid collaborations",
        counterexamples: "generic promotions",
        expectedPendingVersionId: null
      })
    })));
    expect(await screen.findByRole("heading", { name: "Confirm category policy" })).toBeInTheDocument();
    expect(screen.getByText("Paid collaborations")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Activate" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels/label-1/policy/activate", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ versionId: "policy-1" })
    })));
    expect(await screen.findByRole("heading", { name: "Details" })).toBeInTheDocument();
    expect(screen.queryByText("Category created.")).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalledWith("/api/agent", expect.anything());
  });

  it("translates hollin language into a verified-domain interpretation during the confirm gate", async () => {
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    await screen.findByText("Brand deals");

    fireEvent.click(screen.getByRole("button", { name: "New category" }));
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Hollin" } });
    fireEvent.change(screen.getByLabelText("Definition"), { target: { value: "Email from hollin.jp" } });
    fireEvent.click(screen.getByRole("button", { name: "Create category" }));

    await waitFor(() => expect(new URLSearchParams(window.location.search).get("manageCategory")).toBe("custom:label-2"));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ name: "Hollin", description: "Email from hollin.jp", routingInstructions: "Email from hollin.jp", status: "proposed" })
    })));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels/label-2/policy", expect.objectContaining({ method: "POST" })));

    expect(await screen.findByRole("heading", { name: "Confirm category policy" })).toBeInTheDocument();
    expect(screen.getByText("Verified hollin.jp mail.")).toBeInTheDocument();
  });

  it("closes on Escape", async () => {
    const onClose = vi.fn();
    renderWithIntl(<CategoryManager variant="sheet" open onClose={onClose} />, { locale: "en" });
    await screen.findByText("Brand deals");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps categories editable when rule counts fail", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).startsWith("/api/email/labels?managerCache=")) {
        return new Response(JSON.stringify({ labels: [customLabel] }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "Rule service unavailable" }), { status: 503 });
    }));

    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });

    expect(await screen.findByText("Brand deals")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Rule counts are unavailable right now.");
    expect(screen.getByRole("button", { name: "New category" })).toBeEnabled();
  });

  it("returns from the category detail to the list", async () => {
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    fireEvent.click(await screen.findByRole("button", { name: /Mail status/ }));
    fireEvent.click(screen.getByRole("button", { name: /Needs action/ }));
    await screen.findByText("Messages that need a reply, decision, or other action.");

    fireEvent.click(screen.getByRole("button", { name: "Back to Categories & Rules" }));
    expect(await screen.findByText("Brand deals")).toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).get("manageCategory")).toBeNull();
  });

  it("marks a page-level category detail header for shared-centerline layout", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1");
    window.history.replaceState(null, "", "/settings/email/categories?manage=categories&manageCategory=custom%3Alabel-1");

    renderWithIntl(<CategoryManager variant="page" />, { locale: "en" });

    const title = await screen.findByRole("heading", { name: "Brand deals" });
    const header = title.closest("header");
    expect(header).toHaveClass("om-category-manager-detail-header");
    expect(header?.querySelector(":scope > .om-category-manager-detail-header-row > .om-button + .om-category-manager-heading")).not.toBeNull();
  });

  it("uses the same centered detail header row in the sheet", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1");
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });

    const title = await screen.findByRole("heading", { name: "Brand deals" });
    const header = title.closest("header");
    expect(header).toHaveClass("om-category-manager-detail-header");
    expect(header?.querySelector(":scope > .om-category-manager-detail-header-row > .om-button + .om-category-manager-heading")).not.toBeNull();
    expect(header?.querySelector("[aria-label=\"Close\"]")).not.toBeNull();
  });

  it("returns from the rule editor to the category detail even without prior in-sheet history", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1&manageRule=new");
    window.history.replaceState(null, "", "/inbox?manage=categories&manageCategory=custom%3Alabel-1&manageRule=new");
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });

    expect(await screen.findByRole("button", { name: "Suggest rule" })).toBeInTheDocument();
    expect(screen.queryByText(/Only for Brand deals mail/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to category" }));

    expect(await screen.findByDisplayValue("Brand deals")).toBeInTheDocument();
    const params = new URLSearchParams(window.location.search);
    expect(params.get("manageRule")).toBeNull();
    expect(params.get("manageCategory")).toBe("custom:label-1");
  });

  it("normalizes retired Advanced URLs to the category list", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageView=advanced");
    window.history.replaceState(null, "", "/inbox?manage=categories&manageView=advanced");
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });

    expect(await screen.findByText("Brand deals")).toBeInTheDocument();
    await waitFor(() => expect(new URLSearchParams(window.location.search).has("manageView")).toBe(false));
    expect(screen.queryByText("Advanced")).not.toBeInTheDocument();
  });

  it("hides legacy priority rules reached through a stale deep link", async () => {
    const originalFetch = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("/api/email/category-manager-config?managerCache=") && !init?.method) {
        return new Response(JSON.stringify({ rules: [{
          id: "legacy-priority-rule",
          matchType: "exact_sender",
          matchValue: "legacy@example.com",
          action: "priority_sender",
          target: { kind: "priority", priority: "high" },
          source: "user_explicit",
          enabled: true,
          matchCount: 1
        }] }), { status: 200 });
      }
      return originalFetch(input, init);
    }));
    mocks.params = new URLSearchParams("manage=categories&manageRule=legacy-priority-rule");
    window.history.replaceState(null, "", "/inbox?manage=categories&manageRule=legacy-priority-rule");
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });

    expect(await screen.findByText("Brand deals")).toBeInTheDocument();
    await waitFor(() => expect(new URLSearchParams(window.location.search).has("manageRule")).toBe(false));
    expect(screen.queryByRole("option", { name: "High priority" })).not.toBeInTheDocument();
  });

  it("returns focus to the Customize trigger when the sheet unmounts", async () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Customize";
    document.body.appendChild(trigger);
    const focus = vi.spyOn(trigger, "focus");
    const { unmount } = renderWithIntl(
      <CategoryManager variant="sheet" open onClose={() => undefined} returnFocusRef={{ current: trigger }} />,
      { locale: "en" }
    );
    await screen.findByText("Brand deals");

    unmount();
    expect(focus).toHaveBeenCalledOnce();
    trigger.remove();
  });

  it("warns before saving a Spam rule and preserves the structured target", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=workflow%3Aspam&manageRule=new");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    await screen.findByRole("button", { name: "Suggest rule" });
    fireEvent.change(screen.getByLabelText("Describe the messages to match"), { target: { value: "messages about offers" } });
    fireEvent.click(screen.getByRole("button", { name: "Suggest rule" }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit conditions" }));
    await screen.findByText("Future incoming mail is matched automatically.");
    expect(screen.queryByRole("option", { name: "High priority" })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Never spam" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByDisplayValue("都市分析入門"), { target: { value: "offers.example" } });
    fireEvent.click(screen.getByRole("button", { name: "Approve rule" }));

    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Destructive mail status")));
    await waitFor(() => {
      const call = vi.mocked(fetch).mock.calls.find(([input, init]) => String(input) === "/api/email/triage-rule-sets" && init?.method === "POST");
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
        groups: [{ conditions: [{ matchType: "subject_contains", matchValue: "offers.example" }] }],
        target: { kind: "workflow", view: "spam" }
      });
    });
    confirm.mockRestore();
  });

  it("shows scoped-check progress and clears it when the draft changes", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1&manageRule=new");
    const originalFetch = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/email/triage-rule-sets/preview") return new Response(JSON.stringify({ preview: { id: "scoped-preview", status: "pending", total: 4, completed: 0, matched: 0, failed: 0 } }));
      if (String(input) === "/api/email/triage-rule-sets/preview/scoped-preview") return new Response(JSON.stringify({ preview: { id: "scoped-preview", status: "running", total: 4, completed: 2, matched: 1, failed: 0 } }));
      return originalFetch(input, init);
    }));
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    await screen.findByRole("button", { name: "Suggest rule" });
    fireEvent.change(screen.getByLabelText("Describe the messages to match"), { target: { value: "course" } });
    fireEvent.click(screen.getByRole("button", { name: "Suggest rule" }));
    // On a slow machine the button can appear before the suggestion enables it.
    const previewButton = await screen.findByRole("button", { name: "Preview recent matches" });
    await waitFor(() => expect(previewButton).toBeEnabled(), { timeout: 5_000 });
    fireEvent.click(previewButton);
    // Progress arrives on the first poll, which can take over a second on a busy machine.
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Checked 2 of 4 matching emails."), { timeout: 5_000 });
    fireEvent.click(screen.getByRole("button", { name: "Edit conditions" }));
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "new course" } });
    expect(screen.queryByText("Checked 2 of 4 matching emails.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Preview recent matches" })).toBeEnabled();
  }, 15_000);

  it("opens saved rules as summaries and restores saved values on Cancel", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1&manageRule=saved-summary");
    let saved = { id: "saved-summary", groups: [{ conditions: [{ matchType: "exact_sender", matchValue: "teacher@hollin.jp" }] }], target: { kind: "category", labelId: "label-1" }, source: "user_explicit", enabled: true, matchCount: 0 };
    const originalFetch = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("/api/email/category-manager-config?")) return new Response(JSON.stringify({ rules: [], ruleSets: [saved] }));
      if (String(input) === "/api/email/triage-rule-sets/saved-summary" && init?.method === "PATCH") {
        saved = { ...saved, ...JSON.parse(String(init.body)) };
        return new Response(JSON.stringify({ ruleSet: saved }));
      }
      return originalFetch(input, init);
    }));
    const view = renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    expect(await screen.findByRole("region", { name: "Saved rule" })).toHaveTextContent("teacher@hollin.jp");
    expect(screen.queryByLabelText("Value")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Preview recent matches" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Disable" })).toBeEnabled();
    expect(screen.getByText("Rule logic").closest("details")).not.toHaveAttribute("open");
    fireEvent.click(screen.getByRole("button", { name: "Edit conditions" }));
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "discard@hollin.jp" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("region", { name: "Saved rule" })).toHaveTextContent("teacher@hollin.jp");
    expect(fetch).not.toHaveBeenCalledWith("/api/email/triage-rule-sets/saved-summary", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Edit conditions" }));
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "saved@hollin.jp" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("region", { name: "Saved rule" })).toHaveTextContent("saved@hollin.jp");
    expect(screen.queryByLabelText("Value")).not.toBeInTheDocument();
    view.unmount();
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    expect(await screen.findByRole("region", { name: "Saved rule" })).toHaveTextContent("saved@hollin.jp");
    const patchesBefore = vi.mocked(fetch).mock.calls.filter(([input, init]) => String(input).includes("saved-summary") && init?.method === "PATCH").length;
    fireEvent.change(screen.getByLabelText("Change the rule"), { target: { value: "also match course subjects" } });
    fireEvent.click(screen.getByRole("button", { name: "Update draft" }));
    expect(await screen.findByRole("region", { name: "Proposed rule" })).toHaveTextContent("都市分析入門");
    expect(vi.mocked(fetch).mock.calls.filter(([input, init]) => String(input).includes("saved-summary") && init?.method === "PATCH")).toHaveLength(patchesBefore);
    fireEvent.click(screen.getByRole("button", { name: "Approve rule" }));
    expect(await screen.findByRole("region", { name: "Saved rule" })).toHaveTextContent("都市分析入門");
  });

  it("keeps a natural-language proposal pending until the user approves it", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=workflow%3Asuggestions&manageRule=new");
    const originalFetch = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/email/triage-rule-proposals") {
        return new Response(JSON.stringify({ proposal: {
          originalIntent: "Career office internships",
          target: { kind: "workflow", view: "suggestions" },
          groups: [{ conditions: [{ matchType: "authenticated_domain", matchValue: "careers.example" }, { matchType: "subject_contains", matchValue: "Tell Alba how to refine this category. Be specific." }] }],
          summary: "Career-office internship mail goes to Suggestions.",
          warnings: []
        } }), { status: 200 });
      }
      if (String(input) === "/api/email/triage-rule-sets" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ ruleSet: { id: "set-1", ...body, source: "user_explicit", enabled: true, matchCount: 0 } }), { status: 201 });
      }
      return originalFetch(input, init);
    }));
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    await screen.findByRole("button", { name: "Suggest rule" });
    expect(screen.queryByRole("button", { name: "Edit conditions" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Describe the messages to match"), { target: { value: "Career office internships" } });
    fireEvent.click(screen.getByRole("button", { name: "Suggest rule" }));
    expect(await screen.findByRole("region", { name: "Proposed rule" })).toHaveTextContent("If all of these match: the sending domain from authentication data is exactly careers.example;");
    expect(screen.queryByText("Career-office internship mail goes to Suggestions.")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Change the rule")).toBeInTheDocument();

    expect(fetch).not.toHaveBeenCalledWith("/api/email/triage-rule-sets", expect.anything());

    fireEvent.click(screen.getByRole("button", { name: "Approve rule" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/triage-rule-sets", expect.objectContaining({ method: "POST" })));
  });

  it("shows the completed recent-match preview after the durable preview is ready", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=workflow%3Asuggestions&manageRule=new");
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    await screen.findByRole("button", { name: "Suggest rule" });

    fireEvent.change(screen.getByLabelText("Describe the messages to match"), { target: { value: "Urban analysis course" } });
    fireEvent.click(screen.getByRole("button", { name: "Suggest rule" }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit conditions" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview recent matches" }));

    expect(await screen.findByRole("status")).toHaveTextContent("3 recent emails match this rule.");
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/triage-rule-sets/preview", expect.objectContaining({ method: "POST" })));
  });

  it("proposes a rule from a mixed-language description and preserves non-English phrases", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=workflow%3Asuggestions&manageRule=new");
    const originalFetch = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/email/triage-rule-proposals") {
        const body = JSON.parse(String(init?.body)) as { instruction: string; target: unknown };
        expect(body.instruction).toContain("都市分析入門");
        expect(body.target).toEqual({ kind: "workflow", view: "suggestions" });
        return new Response(JSON.stringify({ proposal: {
          originalIntent: "emails about 都市分析入門 should be triaged into important",
          target: { kind: "workflow", view: "suggestions" },
          groups: [{ conditions: [{ matchType: "subject_contains", matchValue: "都市分析入門" }] }],
          summary: "都市分析入門 主题的邮件进入 Suggestions。",
          warnings: []
        } }), { status: 200 });
      }
      return originalFetch(input, init);
    }));
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    await screen.findByRole("button", { name: "Suggest rule" });

    fireEvent.change(screen.getByLabelText("Describe the messages to match"), { target: { value: "emails about 都市分析入門 should be triaged into important" } });
    fireEvent.click(screen.getByRole("button", { name: "Suggest rule" }));

    expect(await screen.findByRole("region", { name: "Proposed rule" })).toHaveTextContent("If the subject contains 都市分析入門");
    expect(screen.getAllByText((content, element) => content.includes("都市分析入門") && element?.tagName !== "TEXTAREA").length).toBeGreaterThan(0);
  });

  it("surfaces the runtime error when the agent returns an error field", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=workflow%3Asuggestions&manageRule=new");
    const originalFetch = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/email/triage-rule-proposals") {
        return new Response(JSON.stringify({ error: "OpenClaw binding missing" }), { status: 503 });
      }
      return originalFetch(input, init);
    }));
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    await screen.findByRole("button", { name: "Suggest rule" });

    fireEvent.change(screen.getByLabelText("Describe the messages to match"), { target: { value: "Career office internships" } });
    fireEvent.click(screen.getByRole("button", { name: "Suggest rule" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/OpenClaw binding missing/);
    expect(screen.queryByText("Proposed rule")).not.toBeInTheDocument();
  });

  it("surfaces the runtime reply when the agent explains instead of returning a structured proposal", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=workflow%3Asuggestions&manageRule=new");
    const originalFetch = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/email/triage-rule-proposals") {
        return new Response(JSON.stringify({ clarification: "Tell me which messages should match." }), { status: 422 });
      }
      return originalFetch(input, init);
    }));
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    await screen.findByRole("button", { name: "Suggest rule" });

    fireEvent.change(screen.getByLabelText("Describe the messages to match"), { target: { value: "Career office internships" } });
    fireEvent.click(screen.getByRole("button", { name: "Suggest rule" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Tell me which messages should match.");
  });

  it("proposes and approves a natural-language matching correction inline", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1");
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    await screen.findByDisplayValue("Brand deals");

    fireEvent.click(screen.getByRole("button", { name: "Refine this category" }));
    fireEvent.change(screen.getByPlaceholderText("Tell Alba how to refine this category. Be specific."), { target: { value: "Exclude alumni newsletters" } });
    fireEvent.click(screen.getByRole("button", { name: "Prepare refinement" }));
    expect(await screen.findByText("Exclude alumni newsletters.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve and apply" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels/label-1/refinements/proposal-1/approve", { method: "PATCH" }));
    expect(window.location.pathname).toBe("/inbox");
  });

  it("confirms archive and reports that attached rules stay disabled", async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
    await screen.findByDisplayValue("Brand deals");

    fireEvent.click(screen.getByRole("button", { name: "Archive" }));

    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels/label-1", { method: "DELETE" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Category archived.");
    confirm.mockRestore();
  });

  it("renders localized manager chrome", async () => {
    mocks.locale = "zh-CN";
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "zh-CN" });

    expect(await screen.findByRole("heading", { name: "分类与规则" })).toBeInTheDocument();
    expect(screen.getByText("自定义分类")).toBeInTheDocument();
    expect(screen.getByText("邮件状态规则")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭" })).toBeInTheDocument();
  });
});


describe("additional category rule association", () => {
  beforeEach(() => {
    mocks.ai = true; mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1"); mockFetch(); });
  for (const locale of ["en", "zh-CN"] as const) it(`lists destination and scoped rules once in ${locale}`, async () => {
    const base = { source: "user_explicit", enabled: true, matchCount: 5 };
    const groups = (value: string) => [{ conditions: [{ matchType: "exact_sender", matchValue: value }] }];
    const ruleSets = [
      { ...base, id: "sender", groups: groups("ruohale@gmail.com"), target: { kind: "category", labelId: "label-1" }, legacyRuleId: "represented" },
      { ...base, id: "scoped", groups: groups("scoped@example.com"), target: { kind: "workflow", view: "important" }, scopeLabelId: "label-1" },
      { ...base, id: "both", groups: groups("both@example.com"), target: { kind: "category", labelId: "label-1", workflowView: "suggestions" }, scopeLabelId: "label-1" },
      { ...base, id: "other", groups: groups("other@example.com"), target: { kind: "category", labelId: "label-2" }, scopeLabelId: "label-1" },
      { ...base, id: "disabled", groups: groups("disabled@example.com"), target: { kind: "category", labelId: "label-1" }, enabled: false },
      { ...base, id: "unrelated", groups: groups("unrelated@example.com"), target: { kind: "category", labelId: "label-2" } }
    ];
    const rules = [
      { ...base, id: "represented", matchType: "exact_sender", matchValue: "duplicate@example.com", target: { kind: "category", labelId: "label-1" } },
      { ...base, id: "legacy", matchType: "exact_sender", matchValue: "legacy@example.com", target: { kind: "category", labelId: "label-1" } }
    ];
    const originalFetch = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("/api/email/category-manager-config?")) return new Response(JSON.stringify({ rules, ruleSets }));
      if (String(input).startsWith("/api/email/labels?")) return new Response(JSON.stringify({ labels: [customLabel, { ...customLabel, id: "label-2", name: "Other category" }] }));
      return originalFetch(input, init);
    }));
    const view = renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale });
    let section = await screen.findByRole("region", { name: locale === "en" ? "Additional triage rules" : "附加分诊规则" });
    await waitFor(() => expect(within(section).getAllByRole("button")).toHaveLength(7));
    expect(section).not.toHaveTextContent("duplicate@example.com");
    expect(section).not.toHaveTextContent("unrelated@example.com");
    expect(within(section).getByRole("button", { name: /ruohale@gmail.com/ })).toHaveTextContent(locale === "en" ? "Add to Brand deals" : "添加到Brand deals");
    expect(within(section).getByRole("button", { name: /scoped@example.com/ })).toHaveTextContent(locale === "en" ? "Within Brand deals → For review" : "在Brand deals内 → 待查看");
    expect(within(section).getByRole("button", { name: /other@example.com/ })).toHaveTextContent("Other category");
    expect(within(section).getAllByRole("button", { name: /both@example.com/ })).toHaveLength(1);
    expect(within(section).getByRole("button", { name: /disabled@example.com/ })).toHaveTextContent(locale === "en" ? "disabled" : "已禁用");
    for (const [value, id] of [["ruohale@gmail.com", "sender"], ["scoped@example.com", "scoped"]]) {
      fireEvent.click(within(section).getByRole("button", { name: new RegExp(value) }));
      expect(window.location.search).toContain(`manageRule=${id}`);
      expect(screen.getByRole("region", { name: locale === "en" ? "Saved rule" : "已保存的规则" })).toHaveTextContent(value);
      fireEvent.click(screen.getByRole("button", { name: "Back to category" }));
      section = screen.getByRole("region", { name: locale === "en" ? "Additional triage rules" : "附加分诊规则" });
    }
    view.unmount(); mocks.params = new URLSearchParams("manage=categories");
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale });
    const category = await screen.findByRole("button", { name: /Brand deals/ });
    await waitFor(() => expect(category).toHaveTextContent("5/6"));
  });
});


describe("recent rule application copy", () => {
  for (const locale of ["en", "zh-CN"] as const) for (const count of [0, 1, 5]) it(`formats ${count} queued messages in ${locale}`, async () => {
    mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1&manageRule=apply-copy"); mockFetch();
    const saved = { id: "apply-copy", groups: [{ conditions: [{ matchType: "exact_sender", matchValue: "ruohale@gmail.com" }] }], target: { kind: "category", labelId: "label-1" }, source: "user_explicit", enabled: true, matchCount: 0 };
    const originalFetch = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/email/category-manager-config?")) return new Response(JSON.stringify({ rules: [], ruleSets: [saved] }));
      if (url.endsWith("/apply-to-recent")) return new Response(JSON.stringify(init?.method === "POST" ? { result: { enqueued: count, matched: count === 0 ? 5 : count } } : { progress: { total: count, pending: 0, running: 0, succeeded: count, failed: 0, deadLetter: 0 } }));
      return originalFetch(input, init);
    }));
    renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale });
    fireEvent.click(await screen.findByRole("button", { name: locale === "en" ? "Apply to recent" : "应用到最近邮件" }));
    await screen.findByText(count === 0 ? (locale === "en" ? "Matching recent emails are already queued for processing." : "匹配的最近邮件已在处理队列中。") : (locale === "en" ? `Queued ${count} ${count === 1 ? "message" : "messages"} for processing` : `已加入队列 ${count} 封待处理邮件`));
    expect(screen.queryByText(/\{count, plural/)).not.toBeInTheDocument();
  });
});

describe("free category controls", () => {
beforeEach(() => { vi.clearAllMocks(); mocks.ai=false; mocks.params=new URLSearchParams("manage=categories"); window.history.replaceState(null,"","/inbox?manage=categories"); localStorage.clear(); mockFetch(); });
it("creates a free manual category without compiling an AI policy", async () => {
  mocks.ai=false;
  renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, {locale:"en"});
  fireEvent.click(await screen.findByRole("button",{name:"New category"}));
  fireEvent.click(screen.getByLabelText("Add by hand"));
  fireEvent.change(await screen.findByLabelText("Name"),{target:{value:"Manual clients"}});
  fireEvent.click(screen.getByRole("button",{name:"Create category"}));
  await waitFor(()=>expect(fetch).toHaveBeenCalledWith("/api/email/labels",expect.objectContaining({method:"POST",body:JSON.stringify({name:"Manual clients",description:"",routingInstructions:"",status:"active",applicationMode:"manual"})})));
  expect(vi.mocked(fetch).mock.calls.some(([url,init])=>String(url).includes("/policy")&&init?.method==="POST")).toBe(false);
});
it("saves a no-AI category's sender condition as a category rule and sorts recent mail with it", async () => {
  const originalFetch = fetch;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/email/triage-rule-sets" && init?.method === "POST") return new Response(JSON.stringify({ ruleSet: { id: "set-1", ...JSON.parse(String(init.body)), enabled: true, source: "user_explicit", matchCount: 0 } }), { status: 201 });
    if (url === "/api/email/triage-rule-sets/set-1/apply-to-recent") return new Response(JSON.stringify({ result: { enqueued: 3, matched: 3 } }));
    return originalFetch(input, init);
  }));
  renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, {locale:"en"});
  fireEvent.click(await screen.findByRole("button",{name:"New category"}));
  expect(screen.queryByLabelText("Definition")).not.toBeInTheDocument();
  expect(screen.queryByRole("option",{name:"AI meaning"})).not.toBeInTheDocument();
  fireEvent.change(await screen.findByLabelText("Name"),{target:{value:"Receipts"}});
  fireEvent.change(screen.getByLabelText("Value"),{target:{value:" shop@example.com "}});
  fireEvent.click(screen.getByRole("button",{name:"Create category"}));
  await waitFor(()=>expect(fetch).toHaveBeenCalledWith("/api/email/triage-rule-sets",expect.objectContaining({method:"POST",body:JSON.stringify({groups:[{conditions:[{matchType:"exact_sender",matchValue:"shop@example.com"}]}],target:{kind:"category",labelId:"label-2"}})})));
  await waitFor(()=>expect(fetch).toHaveBeenCalledWith("/api/email/triage-rule-sets/set-1/apply-to-recent",expect.objectContaining({method:"POST"})));
});
it("saves a sender domain condition with an attachment exception", async () => {
  const originalFetch = fetch;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/email/triage-rule-sets" && init?.method === "POST") return new Response(JSON.stringify({ ruleSet: { id: "set-1", ...JSON.parse(String(init.body)), enabled: true, source: "user_explicit", matchCount: 0 } }), { status: 201 });
    if (url === "/api/email/triage-rule-sets/set-1/apply-to-recent") return new Response(JSON.stringify({ result: { enqueued: 0, matched: 0 } }));
    return originalFetch(input, init);
  }));
  renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, {locale:"en"});
  fireEvent.click(await screen.findByRole("button",{name:"New category"}));
  fireEvent.change(await screen.findByLabelText("Name"),{target:{value:"School"}});
  fireEvent.change(screen.getByLabelText("Condition"),{target:{value:"sender_domain"}});
  fireEvent.change(screen.getByLabelText("Value"),{target:{value:"@hollin.jp"}});
  fireEvent.click(screen.getByRole("button",{name:"Add condition"}));
  fireEvent.change(screen.getAllByLabelText("Condition")[1],{target:{value:"has_attachment"}});
  expect(screen.getAllByLabelText("Value")).toHaveLength(1);
  fireEvent.click(screen.getAllByRole("checkbox",{name:"Except when"})[1]);
  fireEvent.click(screen.getByRole("button",{name:"Create category"}));
  await waitFor(()=>expect(fetch).toHaveBeenCalledWith("/api/email/triage-rule-sets",expect.objectContaining({method:"POST",body:JSON.stringify({groups:[{conditions:[{matchType:"sender_domain",matchValue:"@hollin.jp"},{matchType:"has_attachment",matchValue:"yes",negated:true}]}],target:{kind:"category",labelId:"label-2"}})})));
});
it("saves a name-only manual category edit without requesting AI", async () => {
  mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1");
  const originalFetch = fetch;
  const manual = { ...customLabel, applicationMode: "manual", description: "", routingInstructions: "" };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith("/api/email/labels?")) return new Response(JSON.stringify({ labels: [manual] }));
    if (String(input) === "/api/email/labels/label-1" && init?.method === "PATCH") return new Response(JSON.stringify({ label: { ...manual, ...JSON.parse(String(init.body)) } }));
    return originalFetch(input, init);
  }));
  renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Renamed manual category" } });
  expect(screen.getByRole("button", { name: /^Save$/ })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/email/labels/label-1", expect.objectContaining({ method: "PATCH", body: expect.stringContaining('"interpret":false') })));
  expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).includes("/policy") && init?.method === "POST")).toBe(false);
});
it("retains saved conditions when an enabled-only response omits them", async () => {
  mocks.params = new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1&manageRule=toggle");
  const originalFetch = fetch;
  const saved = { id: "toggle", groups: [{ conditions: [{ matchType: "exact_sender", matchValue: "manual@example.invalid" }] }], target: { kind: "category", labelId: "label-1" }, enabled: true, source: "user_explicit", matchCount: 0 };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith("/api/email/category-manager-config?")) return new Response(JSON.stringify({ rules: [], ruleSets: [saved] }));
    if (String(input) === "/api/email/triage-rule-sets/toggle" && init?.method === "PATCH") return new Response(JSON.stringify({ ruleSet: { ...saved, groups: [], enabled: JSON.parse(String(init.body)).enabled } }));
    return originalFetch(input, init);
  }));
  renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, { locale: "en" });
  fireEvent.click(await screen.findByRole("button", { name: "Disable" }));
  await screen.findByRole("button", { name: "Enable" });
  expect(screen.getByRole("region", { name: "Saved rule" })).toHaveTextContent("manual@example.invalid");
  fireEvent.click(screen.getByRole("button", { name: "Enable" }));
  await screen.findByRole("button", { name: "Disable" });
  fireEvent.click(screen.getByRole("button", { name: "Edit conditions" }));
  expect(screen.getByLabelText("Value")).toHaveValue("manual@example.invalid");
});
it("opens structured rules for free accounts without an AI proposal", async () => {
  mocks.ai=false;
  mocks.params=new URLSearchParams("manage=categories&manageCategory=custom%3Alabel-1&manageRule=new");
  renderWithIntl(<CategoryManager variant="sheet" open onClose={() => undefined} />, {locale:"en"});
  await screen.findByText("Add condition");
  expect(screen.queryByRole("button",{name:"Suggest rule"})).not.toBeInTheDocument();
});

});

describe("default workflow rule details", () => {
  beforeEach(() => {
    vi.clearAllMocks(); mocks.ai = true;
    mocks.params = new URLSearchParams("manage=categories");
    window.history.replaceState(null, "", "/inbox?manage=categories");
    localStorage.clear(); mockFetch();
    const originalFetch = fetch;
    const ruleSets = [
      { id: "important", target: { kind: "workflow", view: "important" }, enabled: true },
      { id: "spam-1", target: { kind: "workflow", view: "spam" }, enabled: true },
      { id: "spam-2", target: { kind: "workflow", view: "spam" }, enabled: true },
      { id: "disabled", target: { kind: "workflow", view: "waiting" }, enabled: false },
      { id: "category-only", target: { kind: "category", labelId: "label-1" }, enabled: true }
    ].map(rule => ({ ...rule, source: "user_explicit", matchCount: 0, groups: [{ conditions: [{ matchType: "exact_sender", matchValue: `${rule.id}@example.com` }] }] }));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("/api/email/category-manager-config?")) return new Response(JSON.stringify({ rules: [], ruleSets }));
      return originalFetch(input, init);
    }));
  });
  for (const [view, name, count, ids] of [
    ["important", "For review", "1/1", ["important"]],
    ["spam", "Spam", "2/2", ["spam-1", "spam-2"]],
    ["fyi", "FYI", "0/1", ["disabled"]]
  ] as const) it(`opens the counted ${view} rules and existing rule`, async () => {
    renderWithIntl(<CategoryManager variant="page" />, { locale: "en" });
    fireEvent.click(await screen.findByRole("button", { name: /Mail status/ }));
    expect(screen.queryByRole("button", { name: /^Waiting/ })).not.toBeInTheDocument();
    const row = screen.getByRole("button", { name: new RegExp(`^${name}`) });
    await waitFor(() => expect(row).toHaveTextContent(count));
    expect(within(row).getByText(`${view === "fyi" ? 0 : ids.length} enabled rules out of ${ids.length} total rules`)).toBeInTheDocument();
    fireEvent.click(row);
    const section = screen.getByRole("region", { name: "Additional triage rules" });
    expect(within(section).getByRole("button", { name: "Add rule" })).toBeInTheDocument();
    expect(section.querySelectorAll(".om-rule-row")).toHaveLength(ids.length);
    expect(section).not.toHaveTextContent("category-only@example.com");
    if (view === "fyi") expect(section).toHaveTextContent("disabled");
    expect(document.querySelector(".om-banner-warning") !== null).toBe(view === "spam");
    fireEvent.click(within(section).getByRole("button", { name: new RegExp(`${ids[0]}@example.com`) }));
    expect(screen.getByRole("region", { name: "Saved rule" })).toHaveTextContent(`${ids[0]}@example.com`);
    expect(window.location.search).toContain(`manageRule=${ids[0]}`);
    fireEvent.click(screen.getByRole("button", { name: "Back to category" }));
    expect(screen.getByRole("region", { name: "Additional triage rules" })).toBeInTheDocument();
  });
  for (const view of ["suggestions", "done", "trash"]) it(`shows rules and an explicit empty state in ${view}`, async () => {
    mocks.params = new URLSearchParams(`manage=categories&manageCategory=workflow:${view}`);
    renderWithIntl(<CategoryManager variant="page" />, { locale: "en" });
    const section = await screen.findByRole("region", { name: "Additional triage rules" });
    expect(section).toHaveTextContent("No rules yet.");
    fireEvent.click(within(section).getByRole("button", { name: "Add rule" }));
    expect(window.location.search).toContain("manageRule=new");
    expect(screen.getByRole("button", { name: "Suggest rule" })).toBeInTheDocument();
  });
});