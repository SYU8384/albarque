import React from "react";
import { screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithIntl as render } from "../../tests/utils/renderWithIntl";
import { OnboardingChecklist, SetupGuideButton } from "./onboarding-checklist";
import type { OnboardingTodoItem } from "@/lib/types";

const baseItems: OnboardingTodoItem[] = [
  {
    id: "todo-connect-email",
    kind: "connect_email",
    label: "Connect your email",
    description: "Wire up Gmail or Outlook.",
    done: false
  }
];

describe("OnboardingChecklist", () => {
  it("renders all todo items", () => {
    render(
      <OnboardingChecklist
        collapsed={false}
        items={baseItems}
        onCollapse={() => {}}
        onItemClick={() => {}}
      />
    );
    expect(screen.getByText("Connect your email")).toBeInTheDocument();
    expect(screen.getByText("Wire up Gmail or Outlook.")).toBeInTheDocument();
  });

  it("shows remaining count when items are incomplete", () => {
    render(
      <OnboardingChecklist
        collapsed={false}
        items={baseItems}
        onCollapse={() => {}}
        onItemClick={() => {}}
      />
    );
    expect(screen.getByText(/1 of 1 remaining/)).toBeInTheDocument();
  });

  it("shows all-set message when all items done", () => {
    const doneItems: OnboardingTodoItem[] = [{ ...baseItems[0], done: true }];
    render(
      <OnboardingChecklist
        collapsed={false}
        items={doneItems}
        onCollapse={() => {}}
        onItemClick={() => {}}
      />
    );
    expect(screen.getByText("You're all set!")).toBeInTheDocument();
  });

  it("calls onCollapse when collapse button clicked", async () => {
    const user = userEvent.setup();
    const onCollapse = vi.fn();
    render(
      <OnboardingChecklist
        collapsed={false}
        items={baseItems}
        onCollapse={onCollapse}
        onItemClick={() => {}}
      />
    );
    await user.click(screen.getByRole("button", { name: "Collapse setup guide" }));
    expect(onCollapse).toHaveBeenCalled();
  });

  it("calls onItemClick when an item is clicked", async () => {
    const user = userEvent.setup();
    const onItemClick = vi.fn();
    render(
      <OnboardingChecklist
        collapsed={false}
        items={baseItems}
        onCollapse={() => {}}
        onItemClick={onItemClick}
      />
    );
    await user.click(screen.getByText("Connect your email"));
    expect(onItemClick).toHaveBeenCalledWith(baseItems[0]);
  });

  it("does not call onItemClick for a completed item", async () => {
    const user = userEvent.setup();
    const onItemClick = vi.fn();
    const doneItems: OnboardingTodoItem[] = [{ ...baseItems[0], done: true }];
    render(
      <OnboardingChecklist
        collapsed={false}
        items={doneItems}
        onCollapse={() => {}}
        onItemClick={onItemClick}
      />
    );
    await user.click(screen.getByText("Connect your email"));
    expect(onItemClick).not.toHaveBeenCalled();
  });
});

describe("SetupGuideButton", () => {
  it("calls onClick when clicked", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<SetupGuideButton onClick={onClick} pulse={false} showGlow={false} />);
    await user.click(screen.getByRole("button", { name: "Open setup guide" }));
    expect(onClick).toHaveBeenCalled();
  });

  it("applies the teaching glow when showGlow is true", () => {
    const { container } = render(
      <SetupGuideButton onClick={() => {}} pulse={false} showGlow />
    );
    const button = screen.getByRole("button", { name: "Open setup guide" });
    expect(button.className).toContain("teaching-glow");
    expect(container.querySelector(".setup-guide-arrow")).toBeNull();
  });

  it("does not apply the teaching glow when showGlow is false", () => {
    const { container } = render(
      <SetupGuideButton onClick={() => {}} pulse={false} showGlow={false} />
    );
    expect(screen.getByRole("button", { name: "Open setup guide" }).className).not.toContain("teaching-glow");
    expect(container.querySelector(".setup-guide-arrow")).toBeNull();
  });

  it("applies pulsing class when pulse is true", () => {
    render(<SetupGuideButton onClick={() => {}} pulse showGlow={false} />);
    expect(screen.getByRole("button", { name: "Open setup guide" }).className).toContain("pulsing");
  });
});

describe("OnboardingChecklist (zh-CN)", () => {
  it("renders Chinese copy when wrapped in a zh-CN provider", () => {
    render(
      <OnboardingChecklist
        collapsed={false}
        items={[
          {
            id: "todo-connect-email",
            kind: "connect_email",
            label: "连接邮箱",
            description: "连接 Gmail 或 Outlook，这样我能读取重要邮件并草拟回复等你过目。",
            done: false
          }
        ]}
        onCollapse={() => {}}
        onItemClick={() => {}}
      />,
      { locale: "zh-CN" }
    );
    expect(screen.getByRole("heading", { name: "设置指南" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "收起设置指南" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /连接邮箱/ })).toBeInTheDocument();
    expect(screen.getByText(/剩余 1\/1/)).toBeInTheDocument();
  });

  it("renders the all-set message in Chinese when all items are done", () => {
    render(
      <OnboardingChecklist
        collapsed={false}
        items={[
          {
            id: "todo-connect-email",
            kind: "connect_email",
            label: "连接邮箱",
            description: "连接 Gmail 或 Outlook。",
            done: true
          }
        ]}
        onCollapse={() => {}}
        onItemClick={() => {}}
      />,
      { locale: "zh-CN" }
    );
    expect(screen.getByText("全部搞定！")).toBeInTheDocument();
  });
});
