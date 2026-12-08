import { expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import type { AiReadinessReason } from "@/lib/ai-capabilities";
import { AiFeatureNotice } from "./AiFeatureNotice";

it.each([
  ["not_connected", "AI is not connected. Manual features remain available.", "Connect AI"],
  ["key_rejected", "Your AI provider rejected the saved key. Manual features remain available.", "Check AI settings"],
  ["cooling_down", "Your AI provider asked us to wait. AI will be back shortly, and manual features remain available.", null],
  ["not_entitled", "Manual features are free. AI assistance is a paid feature.", "Upgrade"],
] as const)("says why AI is not ready: %s", (reason: AiReadinessReason, message, link) => {
  renderWithIntl(<AiFeatureNotice ai={{ reason, available: false, permitted: reason !== "not_entitled", upgradeUrl: "https://billing.test" }} />);
  expect(screen.getByRole("status")).toHaveTextContent(message);
  if (link) expect(screen.getByRole("link", { name: link })).toBeInTheDocument();
  // Every notice also explains what works without AI.
  expect(screen.getByRole("link", { name: "What AI adds" })).toHaveAttribute("href", "/settings/ai-features");
  expect(screen.getAllByRole("link")).toHaveLength(link ? 2 : 1);
});

it("says nothing when AI is ready", () => {
  renderWithIntl(<AiFeatureNotice ai={{ reason: "ready", available: true, permitted: true }} />);
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});
