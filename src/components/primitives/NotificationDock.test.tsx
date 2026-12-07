import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { NotificationDock, NotificationSlot } from "./NotificationDock";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

it("hides the empty compact dock and shows real notices when they arrive", async () => {
  function Fixture() {
    const [notice, setNotice] = useState(false);
    return <NotificationDock><button onClick={() => setNotice(value => !value)}>Toggle notice</button>
      <NotificationSlot order={0}><div className="om-toast-region">{notice && <p>Saved</p>}</div></NotificationSlot>
    </NotificationDock>;
  }
  render(<Fixture />);
  const summary = () => document.querySelector(".om-notification-summary");
  await waitFor(() => expect(summary()).toHaveAttribute("hidden"));
  fireEvent.click(screen.getByRole("button", { name: "Toggle notice" }));
  expect(screen.getByText("Saved")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Toggle notice" }));
  await waitFor(() => expect(summary()).toHaveAttribute("hidden"));
});
