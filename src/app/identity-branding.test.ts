import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import enMessages from "@/messages/en.json";
import zhMessages from "@/messages/zh-CN.json";
import manifest from "./manifest";

const root = process.cwd();

describe("official identity branding", () => {
  it("keeps the identity announcement truthful in both public locales", () => {
    expect(enMessages.landing.hero.title).toBe("Your AI personal secretary for email and work.");
    expect(enMessages.landing.hero.eyebrow).toContain("Invite-only alpha");
    expect(zhMessages.landing.hero.title).toBe("你的邮件与工作 AI 个人助理。");
    expect(zhMessages.landing.hero.eyebrow).toContain("邀请制内测");
  });

  it("declares installable browser icons and their source assets", () => {
    expect(manifest().icons).toEqual([
      { src: "/brand/albarque-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/brand/albarque-icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" }
    ]);
    for (const asset of [
      "public/brand/albarque-icon.png",
      "public/brand/albarque-icon-192.png",
      "public/brand/albarque-icon-512.png",
      "src/app/icon.png",
      "src/app/apple-icon.png",
      "src/app/favicon.ico"
    ]) {
      expect(existsSync(resolve(root, asset))).toBe(true);
    }
  });

  it("uses the canonical mark in landing, signed-in chrome, and share artwork", () => {
    const landing = readFileSync(resolve(root, "src/components/landing/landing-page.tsx"), "utf8");
    const topBar = readFileSync(resolve(root, "src/components/chrome/TopBar.tsx"), "utf8");
    const drawer = readFileSync(resolve(root, "src/components/chrome/MobileDrawer.tsx"), "utf8");
    const og = readFileSync(resolve(root, "src/lib/og/landing-share-card.tsx"), "utf8");

    expect(landing).toContain("landing-identity-seal");
    expect(landing).toContain("/brand/albarque-icon-512.png");
    expect(landing).toContain("capabilities.items.${key}.body");
    expect(landing).not.toContain("signals.items.${key}.body");
    expect(topBar).toContain("/brand/albarque-icon-192.png");
    expect(drawer).toContain("/brand/albarque-icon-192.png");
    expect(og).toContain("albarque-icon-512.png");
    expect(og).not.toContain("          OM");
  });
});
