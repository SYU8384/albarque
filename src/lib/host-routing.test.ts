import { describe, expect, it } from "vitest";
import {
  buildHostRedirectUrl,
  getAlbarqueAppOrigin,
  getAlbarquePublicOrigin,
  isAppHost,
  isPublicHost,
  normalizeHostname
} from "./host-routing";

describe("host routing", () => {
  it("normalizes host headers and uses configured canonical origins", () => {
    expect(normalizeHostname(" APP.albarque.com:443 ")).toBe("app.albarque.com");
    expect(isAppHost("app.albarque.com")).toBe(true);
    expect(isPublicHost("www.albarque.com")).toBe(true);
    expect(getAlbarqueAppOrigin({ ALBARQUE_APP_URL: "https://app.example.test/path" })).toBe("https://app.example.test");
    expect(getAlbarquePublicOrigin({ NEXT_PUBLIC_SITE_URL: "https://www.example.test/path" })).toBe("https://www.example.test");
  });

  it("moves apex public pages to www and legacy workspace paths to app", () => {
    expect(buildHostRedirectUrl(new URL("https://albarque.com/"))?.toString()).toBe("https://www.albarque.com/");
    expect(buildHostRedirectUrl(new URL("https://albarque.com/privacy?source=footer"))?.toString()).toBe("https://www.albarque.com/privacy?source=footer");
    expect(buildHostRedirectUrl(new URL("https://albarque.com/zh-CN/terms?source=footer"))?.toString()).toBe("https://www.albarque.com/zh-CN/terms?source=footer");
    expect(buildHostRedirectUrl(new URL("https://albarque.com/inbox?message=abc"))?.toString()).toBe("https://app.albarque.com/inbox?message=abc");
    expect(buildHostRedirectUrl(new URL("https://albarque.com/zh-CN/settings/account?tab=profile"))?.toString()).toBe("https://app.albarque.com/zh-CN/settings/account?tab=profile");
  });

  it("keeps public pages public and moves workspace links to app", () => {
    expect(buildHostRedirectUrl(new URL("https://www.albarque.com/"))).toBeUndefined();
    expect(buildHostRedirectUrl(new URL("https://www.albarque.com/privacy"))).toBeUndefined();
    expect(buildHostRedirectUrl(new URL("https://www.albarque.com/zh-CN/terms"))).toBeUndefined();
    expect(buildHostRedirectUrl(new URL("https://www.albarque.com/login?next=%2Finbox"))?.toString()).toBe("https://app.albarque.com/login?next=%2Finbox");
    expect(buildHostRedirectUrl(new URL("https://www.albarque.com/inbox"))?.toString()).toBe("https://app.albarque.com/inbox");
    expect(buildHostRedirectUrl(new URL("https://app.albarque.com/privacy"))?.toString()).toBe("https://www.albarque.com/privacy");
    expect(buildHostRedirectUrl(new URL("https://app.albarque.com/terms?source=oauth"))?.toString()).toBe("https://www.albarque.com/terms?source=oauth");
  });

  it("never redirects APIs or preview and local hosts", () => {
    expect(buildHostRedirectUrl(new URL("https://albarque.com/api/email/connectors/gmail/oauth/callback?code=code&state=state"))).toBeUndefined();
    expect(buildHostRedirectUrl(new URL("https://albarque-git-main.vercel.app/inbox"))).toBeUndefined();
    expect(buildHostRedirectUrl(new URL("http://localhost:3000/inbox"))).toBeUndefined();
  });
});
