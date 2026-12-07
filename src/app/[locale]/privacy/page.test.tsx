import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getTranslationsMock = vi.fn();

vi.mock("next-intl/server", () => ({
  getTranslations: getTranslationsMock
}));

vi.mock("../../../../i18n/routing", () => ({
  routing: { locales: ["en", "zh-CN"], defaultLocale: "en", localePrefix: "never" }
}));

function processRich(
  text: string,
  chunks: Record<string, (chunks: React.ReactNode) => React.ReactNode>
): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const tagPattern = /<(\w+)>([\s\S]*?)<\/\1>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tagPattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const [, tag, content] = match;
    if (chunks[tag]) {
      parts.push(chunks[tag](content));
    } else {
      parts.push(content);
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return parts;
}

describe("PrivacyPolicyPage", () => {
  beforeEach(() => {
    const messages = JSON.parse(
      readFileSync(join(process.cwd(), "messages/en.json"), "utf8")
    );
    const flat: Record<string, string> = {};
    const flatten = (obj: Record<string, unknown>, prefix = "") => {
      for (const [k, v] of Object.entries(obj)) {
        const path = prefix ? `${prefix}.${k}` : k;
        if (typeof v === "string") flat[path] = v;
        else if (v && typeof v === "object") flatten(v as Record<string, unknown>, path);
      }
    };
    flatten(messages);
    getTranslationsMock.mockImplementation(async (ns: string) => {
      const fn = ((key: string) => flat[`${ns}.${key}`] ?? `${ns}.${key}`) as ((k: string) => string) & {
        rich: (
          k: string,
          chunks: Record<string, (chunks: React.ReactNode) => React.ReactNode>
        ) => React.ReactNode[];
        raw: (k: string) => string;
      };
      fn.rich = (
        key: string,
        chunks: Record<string, (chunks: React.ReactNode) => React.ReactNode>
      ) => {
        const raw = flat[`${ns}.${key}`] ?? `${ns}.${key}`;
        return processRich(raw, chunks);
      };
      fn.raw = (key: string) => flat[`${ns}.${key}`] ?? `${ns}.${key}`;
      return fn;
    });
  });

  it("publishes the Google data disclosures and support contact", async () => {
    const PrivacyPolicyPage = (await import("./page")).default;
    const element = await PrivacyPolicyPage();
    render(element);
    expect(screen.getByRole("heading", { name: "Privacy Policy" })).toBeInTheDocument();
    expect(screen.getByText(/Gmail data/i)).toBeInTheDocument();
    expect(screen.getByText(/Google Calendar data/i)).toBeInTheDocument();
    expect(screen.getByText(/self-hosted AI runtime and the configured model provider/i)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Sign in" })[0]).toHaveAttribute("href", "https://app.albarque.com/login");
    expect(screen.getByRole("link", { name: /Google API Services User Data Policy/i })).toHaveAttribute(
      "href",
      "https://developers.google.com/terms/api-services-user-data-policy"
    );
    expect(screen.getByRole("link", { name: "privacy@albarque.com" })).toHaveAttribute(
      "href",
      "mailto:privacy@albarque.com"
    );
    expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
  });

  it("keeps the legal page inside the landing scroll container", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toMatch(/\.landing-shell\s*\{[\s\S]*?height:\s*100vh;[\s\S]*?overflow-y:\s*auto;/);
    expect(css).not.toMatch(/\.landing-legal\s*\{[\s\S]*?height:\s*auto;/);
  });
});