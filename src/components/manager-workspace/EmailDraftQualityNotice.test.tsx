import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
vi.mock("next-intl",()=>({useLocale:()=>"en"}));
import { EmailDraftQualityNotice } from "./EmailDraftQualityNotice";
describe("draft review notice",()=>{
 it("shows suspicious text even outside a folded card and clears after correction",()=>{
  const {rerender}=render(<EmailDraftQualityNotice text="森田先生\n\nご署名(orBabylon)が必要です。\n\n林文"/>);
  expect(screen.getByRole("status").textContent).toContain("needs review");
  rerender(<EmailDraftQualityNotice text="森田先生\n\nご署名が必要です。\n\n林文"/>);expect(screen.queryByRole("status")).toBeNull();
 });
});