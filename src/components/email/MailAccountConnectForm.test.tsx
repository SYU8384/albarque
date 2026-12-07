import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { EmailSetupWizard } from "../email-setup-wizard";
import { MailAccountConnectForm } from "./MailAccountConnectForm";
import { MAIL_PROVIDERS } from "@/lib/email-accounts";
const providers = Object.fromEntries(
  MAIL_PROVIDERS.map((p) => [p, { available: true }]),
);
afterEach(() => vi.unstubAllGlobals());
describe("guided mailbox connections", () => {
  it.each(["yahoo", "yahoo_japan", "163", "126", "qq"] as const)(
    "connects %s with defaults, email login and no test send",
    async (provider) => {
      const fetch = vi.fn().mockResolvedValue(Response.json({ id: "saved" }));
      vi.stubGlobal("fetch", fetch);
      const connected = vi.fn().mockResolvedValue(undefined);
      renderWithIntl(
        <MailAccountConnectForm
          additional
          providers={providers}
          initialProvider={provider}
          onConnected={connected}
        />,
      );
      const user = userEvent.setup();
      expect(
        screen.getByText("Advanced settings").closest("details"),
      ).not.toHaveAttribute("open");
      await user.type(
        screen.getByLabelText("Email address"),
        "owner@example.com",
      );
      const label =
        provider === "yahoo_japan"
          ? "Yahoo! JAPAN password"
          : provider === "yahoo"
            ? "App password"
            : "Authorization code";
      await user.type(screen.getByLabelText(label), "test-password");
      await user.click(
        screen.getByRole("button", { name: "Verify and connect" }),
      );
      await waitFor(() => expect(connected).toHaveBeenCalledOnce());
      expect(fetch).toHaveBeenCalledOnce();
      const body = JSON.parse(fetch.mock.calls[0][1].body);
      expect(body).toMatchObject({
        provider,
        email: "owner@example.com",
        username: "owner@example.com",
        imapPort: 993,
        smtpPort: 465,
      });
      expect(body).not.toHaveProperty("sendTestEmail");
      expect(body.imapHost).toBe(
        provider === "yahoo_japan"
          ? "imap.mail.yahoo.co.jp"
          : provider === "yahoo"
            ? "imap.mail.yahoo.com"
            : provider === "163"
              ? "imap.163.com"
              : provider === "126"
                ? "imap.126.com"
                : "imap.qq.com",
      );
      expect(body.smtpHost).toBe(body.imapHost.replace(/^imap\./, "smtp."));
    },
  );
  it("guides QQ Mail users to generate an authorization code in Chinese", () => {
    renderWithIntl(
      <MailAccountConnectForm additional providers={providers} initialProvider="qq" onConnected={async () => {}} />,
      { locale: "zh-CN" },
    );
    expect(screen.getByRole("option", { name: "QQ 邮箱" })).toBeInTheDocument();
    expect(screen.getByLabelText("授权码")).toHaveAttribute("type", "password");
    expect(screen.getByText(/「账号与安全」→「安全设置」/)).toBeInTheDocument();
    expect(screen.getByText(/不是 QQ 登录密码，也不是短信验证码/)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "前往 QQ 邮箱获取授权码 ↗" });
    expect(link).toHaveAttribute("href", "https://wx.mail.qq.com/");
    expect(link).toHaveAttribute("target", "_blank");
  });
  it.each(["163", "126"] as const)("shows a recognizable NetEase %s connection in Chinese", (provider) => {
    renderWithIntl(
      <MailAccountConnectForm additional providers={providers} initialProvider={provider} onConnected={async () => {}} />,
      { locale: "zh-CN" },
    );
    expect(screen.getByRole("option", { name: `网易邮箱（${provider}）` })).toBeInTheDocument();
    expect(screen.getByLabelText("授权码")).toHaveAttribute("type", "password");
    expect(screen.getByText(/授权码是网易.*专门给 Albarque/)).toBeInTheDocument();
    expect(screen.getByText(/点击「设置」→「POP3\/SMTP\/IMAP」/)).toBeInTheDocument();
    expect(screen.getByText(/不是邮箱登录密码，也不是短信验证码/)).toBeInTheDocument();
    expect(screen.getByText(/点击「新增授权密码」/)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: provider === "126" ? "前往网易 126 邮箱获取授权码 ↗" : "前往网易邮箱获取授权码 ↗" });
    expect(link).toHaveAttribute("href", `https://mail.${provider}.com/`);
    expect(link).toHaveAttribute("target", "_blank");
  });
  it("blocks unavailable Microsoft sign-in and explains who needs to fix it", () => {
    renderWithIntl(
      <MailAccountConnectForm
        additional
        providers={{
          outlook: { available: false, reason: "configuration_required" },
        }}
        initialProvider="outlook"
        onConnected={async () => {}}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Continue with Microsoft" }),
    ).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Albarque operator",
    );
    expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Continue with Microsoft" }),
    ).not.toBeInTheDocument();
  });
  it("keeps a reconnect bound to the saved account", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(Response.json({ id: "same-account" }));
    vi.stubGlobal("fetch", fetch);
    renderWithIntl(
      <MailAccountConnectForm
        additional
        providers={providers}
        account={{
          id: "same-account",
          provider: "yahoo",
          email: "owner@yahoo.com",
        }}
        onConnected={async () => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText("App password"), {
      target: { value: "replacement" },
    });
    fireEvent.submit(
      screen
        .getByRole("button", { name: "Verify and connect" })
        .closest("form")!,
    );
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
      accountId: "same-account",
      email: "owner@yahoo.com",
      provider: "yahoo",
    });
    expect(screen.getByRole("combobox", { name: "Provider" })).toBeDisabled();
    expect(screen.getByLabelText("Email address")).toHaveAttribute("readonly");
  });
  it.each([
    ["sending_auth", "sending authentication failed"],
    ["sending_temporary", "temporarily rejected sending verification"],
  ])("keeps %s retryable without exposing server errors", async (code, message) => {
    let resolve!: (response: Response) => void;
    const fetch = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    vi.stubGlobal("fetch", fetch);
    renderWithIntl(
      <MailAccountConnectForm
        additional
        providers={providers}
        initialProvider="yahoo"
        onConnected={async () => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText("Email address"), {
      target: { value: "owner@yahoo.com" },
    });
    fireEvent.change(screen.getByLabelText("App password"), {
      target: { value: "test" },
    });
    fireEvent.submit(
      screen
        .getByRole("button", { name: "Verify and connect" })
        .closest("form")!,
    );
    await screen.findByRole("button", { name: /Checking receiving/ });
    expect(
      screen.getByRole("button", { name: /Checking receiving/ }),
    ).toBeDisabled();
    resolve(
      Response.json(
        { code, error: "secret-token-must-not-appear" },
        { status: 400 },
      ),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      message,
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent("secret-token");
    expect(
      screen.getByRole("button", { name: "Verify and connect" }),
    ).toBeEnabled();
  });
  it("clears credentials and overrides when changing providers", async () => {
    renderWithIntl(
      <MailAccountConnectForm
        additional
        providers={providers}
        initialProvider="yahoo"
        onConnected={async () => {}}
      />,
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("App password"), "sensitive");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Provider" }),
      "yahoo_japan",
    );
    expect(screen.getByLabelText("Yahoo! JAPAN password")).toHaveValue("");
    expect(screen.getByRole("link", { name: /setup help/ })).toHaveAttribute(
      "href",
      "https://support.yahoo-net.jp/SccMail/s/article/H000010040",
    );
  });
});

it("uses the same Yahoo guide when connecting from onboarding", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      Response.json({
        enabled: true,
        additionalProviders: true,
        providers,
        accounts: [],
      }),
    ),
  );
  renderWithIntl(
    <EmailSetupWizard
      open
      busy={false}
      initialProvider="yahoo"
      status=""
      onClose={() => {}}
      onSave={() => {}}
      onSendTestEmail={() => {}}
    />,
  );
  expect(await screen.findByLabelText("App password")).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: "Open Yahoo Mail setup help" }),
  ).toHaveAttribute("href", "https://login.yahoo.com/account/security");
  expect(
    screen.getByText("Advanced settings").closest("details"),
  ).not.toHaveAttribute("open");
  expect(screen.queryByPlaceholderText(/16-character/)).not.toBeInTheDocument();
});

it("starts Outlook with one Microsoft button and no pre-sign-in address prompt", () => {
  renderWithIntl(<MailAccountConnectForm additional providers={providers} initialProvider="outlook" onConnected={async () => {}} />);
  expect(screen.getByRole("link", { name: "Continue with Microsoft" })).toBeInTheDocument();
  expect(screen.queryByLabelText("Outlook email address")).not.toBeInTheDocument();
  expect(screen.queryByText("Microsoft isn't returning my email address")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Verify address with Microsoft" })).not.toBeInTheDocument();
});
describe("recent-mail sorting choice", () => {
  it("asks only when Automatic AI is on and sends the chosen window with the connection", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ id: "saved" }));
    vi.stubGlobal("fetch", fetch);
    renderWithIntl(<MailAccountConnectForm additional providers={providers} initialProvider="yahoo" onConnected={async () => {}} />);
    const user = userEvent.setup();
    expect(screen.queryByLabelText("Also sort recent mail")).not.toBeInTheDocument();
    await user.click(screen.getByLabelText("Automatic AI assistance"));
    expect(screen.getByLabelText("Also sort recent mail")).toHaveValue("7");
    await user.selectOptions(screen.getByLabelText("Also sort recent mail"), "3");
    await user.type(screen.getByLabelText("Email address"), "owner@example.com");
    await user.type(screen.getByLabelText("App password"), "test-password");
    await user.click(screen.getByRole("button", { name: "Verify and connect" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ aiEnabled: true, recentTriageDays: 3 });
  });
  it("omits the choice when Automatic AI stays off", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ id: "saved" }));
    vi.stubGlobal("fetch", fetch);
    renderWithIntl(<MailAccountConnectForm additional providers={providers} initialProvider="yahoo" onConnected={async () => {}} />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Email address"), "owner@example.com");
    await user.type(screen.getByLabelText("App password"), "test-password");
    await user.click(screen.getByRole("button", { name: "Verify and connect" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    expect(JSON.parse(fetch.mock.calls[0][1].body)).not.toHaveProperty("recentTriageDays");
  });
  it("carries the choice through Google sign-in", async () => {
    renderWithIntl(<MailAccountConnectForm additional providers={providers} initialProvider="gmail" onConnected={async () => {}} />);
    const link = () => screen.getByRole("link", { name: "Continue with Google" }).getAttribute("href") ?? "";
    expect(link()).not.toContain("recentTriageDays");
    await userEvent.setup().click(screen.getByLabelText("Automatic AI assistance"));
    expect(link()).toContain("aiEnabled=true");
    expect(link()).toContain("recentTriageDays=7");
  });
});
describe("first connection with AI permitted", () => {
  const ai = { permitted: true, runtimeAvailable: true, available: true, reason: "available" as const };
  it("offers Sort my last 7 days as the main action and Just connect beside it for Google", () => {
    renderWithIntl(<MailAccountConnectForm additional providers={providers} initialProvider="gmail" ai={ai} onConnected={async () => {}} />);
    expect(screen.queryByLabelText("Automatic AI assistance")).not.toBeInTheDocument();
    const sort = screen.getByRole("link", { name: "Sort my last 7 days" });
    expect(sort).toHaveClass("om-button-primary");
    expect(sort.getAttribute("href")).toContain("aiEnabled=true");
    expect(sort.getAttribute("href")).toContain("recentTriageDays=7");
    const connect = screen.getByRole("link", { name: "Just connect" }).getAttribute("href") ?? "";
    expect(connect).toContain("aiEnabled=false");
    expect(connect).not.toContain("recentTriageDays");
    expect(screen.getByText(/Both sign in with Google/)).toBeInTheDocument();
  });
  it.each([
    ["Sort my last 7 days", { aiEnabled: true, recentTriageDays: 7 }],
    ["Just connect", { aiEnabled: false }],
  ] as const)("sends the %s choice for a password mailbox", async (name, expected) => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ id: "saved" }));
    vi.stubGlobal("fetch", fetch);
    renderWithIntl(<MailAccountConnectForm additional providers={providers} initialProvider="yahoo" ai={ai} onConnected={async () => {}} />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Email address"), "owner@example.com");
    await user.type(screen.getByLabelText("App password"), "test-password");
    await user.click(screen.getByRole("button", { name }));
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body).toMatchObject(expected);
    if (!expected.aiEnabled) expect(body).not.toHaveProperty("recentTriageDays");
  });
  it("keeps the Automatic AI choice when AI is not permitted, and for a reconnect", () => {
    const { unmount } = renderWithIntl(<MailAccountConnectForm additional providers={providers} initialProvider="gmail" ai={{ ...ai, permitted: false, available: false, reason: "upgrade_required" }} onConnected={async () => {}} />);
    expect(screen.getByLabelText("Automatic AI assistance")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Sort my last 7 days" })).not.toBeInTheDocument();
    unmount();
    renderWithIntl(<MailAccountConnectForm additional providers={providers} account={{ id: "a1", provider: "gmail", email: "owner@gmail.com" }} ai={ai} onConnected={async () => {}} />);
    expect(screen.getByRole("link", { name: "Continue with Google" }).getAttribute("href")).toContain("accountId=a1");
    expect(screen.queryByRole("link", { name: "Sort my last 7 days" })).not.toBeInTheDocument();
  });
});
