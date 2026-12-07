import { test, expect, type BrowserContext, type Page } from "@playwright/test";

const LOCALE = "zh-CN";
const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3100";

type RouteProbe = {
  pathname: string;
  expectedZhSubstrings: string[];
  forbiddenEnSubstrings: string[];
};

const ROUTES: RouteProbe[] = [
  {
    pathname: "/login",
    // SSR-only render (no client hydration): the auth gate shows
    // `auth.checkingSession` before redirecting authenticated users away.
    expectedZhSubstrings: ["正在检查你的会话..."],
    forbiddenEnSubstrings: ["Checking your session", "Sign in"]
  },
  {
    pathname: "/privacy",
    expectedZhSubstrings: [
      // route.privacy.headings
      "本政策的覆盖范围",
      "我们处理的信息",
      "存储、安全与保留",
      // brand stays English but the rest of the page is Chinese
      "登录",
      // footer link
      "服务条款"
    ],
    forbiddenEnSubstrings: [
      "We process",
      "Privacy Policy",
      "How Albarque accesses",
      "Effective 26 August 2026"
    ]
  },
  {
    pathname: "/terms",
    expectedZhSubstrings: [
      // route.terms.headings
      "Albarque 的运营方",
      "授权访问与账户",
      "可接受的使用与你的内容",
      "已连接的服务",
      "服务变更、暂停与终止",
      "免责声明与责任限制",
      "适用法律与争议解决",
      "隐私",
      "变更与联系方式"
    ],
    // Wen LIN and 东京地方法院 (Tokyo District Court) are intentional kept-as-is
    // proper nouns; the agent kept them in romaji / formal name. Skip them.
    forbiddenEnSubstrings: [
      "Terms of Service",
      "Who provides Albarque",
      "Approved access and accounts",
      "Acceptable use and your content"
    ]
  }
];

async function setZhCnCookie(context: BrowserContext): Promise<void> {
  await context.addCookies([
    {
      name: "NEXT_LOCALE",
      value: LOCALE,
      domain: "127.0.0.1",
      path: "/",
      httpOnly: false,
      sameSite: "Lax"
    },
    {
      name: "albarque.prefs.v1.locale",
      value: LOCALE,
      domain: "127.0.0.1",
      path: "/",
      httpOnly: false,
      sameSite: "Lax"
    }
  ]);
}

async function expectChineseOnRoute(probe: RouteProbe, page: Page): Promise<void> {
  const response = await page.goto(BASE_URL + probe.pathname, { waitUntil: "domcontentloaded" });
  expect(response, `navigation for ${probe.pathname} should return a response`).not.toBeNull();
  if (response) {
    const status = response.status();
    expect(status, `${probe.pathname} should be reachable (status ${status})`).toBeGreaterThanOrEqual(200);
    expect(status, `${probe.pathname} should not be a server error (status ${status})`).toBeLessThan(500);
  }

  const html = await page.content();
  // Sanity check the page is in zh-CN via the <html lang> attribute
  expect.soft(html, `${probe.pathname} should have lang="zh-CN"`).toMatch(/<html[^>]*\slang="zh-CN"/);

  for (const zh of probe.expectedZhSubstrings) {
    expect.soft(html, `${probe.pathname} should render "${zh}" in zh-CN`).toContain(zh);
  }
  for (const en of probe.forbiddenEnSubstrings) {
    expect.soft(html, `${probe.pathname} should NOT contain English fallback "${en}"`).not.toContain(en);
  }
}

test.describe("zh-CN public route surface (browser smoke)", () => {
  test("login, privacy, and terms render in zh-CN", async ({ context, page }) => {
    test.setTimeout(60_000);
    await setZhCnCookie(context);
    for (const probe of ROUTES) {
      await expectChineseOnRoute(probe, page);
    }
  });
});