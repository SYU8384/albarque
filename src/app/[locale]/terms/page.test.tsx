import React from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const getTranslationsMock = vi.fn();

vi.mock("next-intl/server", () => ({
  getTranslations: getTranslationsMock
}));

vi.mock("../../../../i18n/routing", () => ({
  routing: { locales: ["en", "zh-CN"], defaultLocale: "en", localePrefix: "never" }
}));

function processRich(text: string, chunks: Record<string, (chunks: React.ReactNode) => React.ReactNode>): React.ReactNode[] {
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

describe("TermsOfServicePage", () => {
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
        rich: (k: string, chunks: Record<string, (chunks: React.ReactNode) => React.ReactNode>) => React.ReactNode[];
        raw: (k: string) => string;
      };
      fn.rich = (key: string, chunks: Record<string, (chunks: React.ReactNode) => React.ReactNode>) => {
        const raw = flat[`${ns}.${key}`] ?? `${ns}.${key}`;
        return processRich(raw, chunks);
      };
      fn.raw = (key: string) => flat[`${ns}.${key}`] ?? `${ns}.${key}`;
      return fn;
    });
  });

  it("publishes the operator, approved-access terms, and legal contacts", async () => {
    const TermsOfServicePage = (await import("./page")).default;
    const element = await TermsOfServicePage();
    render(element);
    expect(screen.getByRole("heading", { name: "Terms of Service" })).toBeInTheDocument();
    expect(screen.getByText(/maintained by its project maintainers/i)).toBeInTheDocument();
    expect(screen.getByText(/available only to people and organizations that we approve/i)).toBeInTheDocument();
    expect(screen.getByText(/Tokyo District Court/i)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Privacy Policy" })[0]).toHaveAttribute("href", "/privacy");
    expect(screen.getByRole("link", { name: "support@albarque.com" })).toHaveAttribute("href", "mailto:support@albarque.com");
    expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
    expect(screen.getAllByRole("link", { name: "Sign in" })[0]).toHaveAttribute("href", "https://app.albarque.com/login");
  });
});