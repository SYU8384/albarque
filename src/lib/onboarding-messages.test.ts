import { describe, expect, it, vi } from "vitest";
import zhMessages from "../../messages/zh-CN.json";
import {
  getOnboardingMessage,
  getOnboardingMessageKey
} from "./onboarding-messages";

const VOICES = [
  "strict_professional",
  "warm_friend",
  "creative_partner",
  "sharp_manager",
  "calm_operator"
] as const;

describe("getOnboardingMessageKey", () => {
  it("returns a stable key per voice preset", () => {
    for (const voice of VOICES) {
      const key = getOnboardingMessageKey("connect_email", voice);
      expect(key).toMatch(/^onboarding\.connectEmail\.[a-z_]+$/);
    }
  });

  it("returns distinct keys for distinct voice presets", () => {
    const keys = new Set(VOICES.map((voice) => getOnboardingMessageKey("connect_email", voice)));
    expect(keys.size).toBe(VOICES.length);
  });
});

describe("getOnboardingMessage (i18n)", () => {
  it("uses the supplied t function for localization when provided", () => {
    const tSpy = vi.fn().mockReturnValue("LOCALIZED");
    const message = getOnboardingMessage(
      "connect_email",
      "calm_operator",
      { agentName: "Mina", itemLabel: "Connect your email" },
      tSpy
    );
    expect(tSpy).toHaveBeenCalledTimes(1);
    expect(tSpy).toHaveBeenCalledWith("onboarding.connectEmail.calm_operator", {
      agentName: "Mina",
      itemLabel: "Connect your email"
    });
    expect(message).toBe("LOCALIZED");
  });

  it("returns the localized string for each voice preset when t is given", () => {
    const tPerVoice: Record<(typeof VOICES)[number], string> = {
      strict_professional: "严格高管",
      warm_friend: "温暖朋友",
      creative_partner: "创意搭档",
      sharp_manager: "犀利经理",
      calm_operator: "冷静运营"
    };
    const t = (key: string) => tPerVoice[key.split(".").pop() as (typeof VOICES)[number]] ?? key;
    const results = VOICES.map((voice) =>
      getOnboardingMessage(
        "connect_email",
        voice,
        { agentName: "Mina", itemLabel: "X" },
        t
      )
    );
    expect(results).toEqual([
      "严格高管",
      "温暖朋友",
      "创意搭档",
      "犀利经理",
      "冷静运营"
    ]);
  });

  it("falls back to the built-in English template when no t function is provided", () => {
    const message = getOnboardingMessage("connect_email", "calm_operator", {
      agentName: "Mina",
      itemLabel: "Connect your email"
    });
    expect(message).toContain("Mina");
    expect(message).toContain("Connect your email");
    expect(message.toLowerCase()).toContain("provider sign-in");
    expect(message).not.toContain("16-character");
  });

  it("renders Chinese onboarding messages via the real zh-CN messages file", () => {
    const root = (zhMessages as Record<string, unknown>).onboarding as Record<string, unknown> | undefined;
    expect(root, "zh-CN messages must contain an onboarding namespace").toBeDefined();
    const connect = root?.connectEmail as Record<string, string> | undefined;
    expect(connect, "zh-CN onboarding.connectEmail namespace must exist").toBeDefined();
    for (const voice of VOICES) {
      expect(typeof connect?.[voice]).toBe("string");
      expect(connect?.[voice]).toMatch(/[一-鿿]/);
    }
  });
});