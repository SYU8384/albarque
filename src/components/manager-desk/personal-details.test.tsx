import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import type { PersonalProfile } from "@/lib/types";
import { PersonalDetailsFields } from "./personal-details";

function Harness({ onValue }: { onValue: (value: PersonalProfile) => void }) {
  const [value, setValue] = useState<PersonalProfile | undefined>(undefined);
  return <PersonalDetailsFields value={value} onChange={(next) => { setValue(next); onValue(next); }} />;
}

it("lets the birthday day be chosen before the month, and trims it to the month chosen later", async () => {
  const user = userEvent.setup();
  let latest: PersonalProfile | undefined;
  renderWithIntl(<Harness onValue={(value) => { latest = value; }} />);

  const day = screen.getByRole("combobox", { name: "Day" });
  expect(day).toBeEnabled();
  expect(day.querySelectorAll("option")).toHaveLength(32);

  await user.selectOptions(day, "31");
  expect(latest).toMatchObject({ birthdayMonth: null, birthdayDay: 31 });

  await user.selectOptions(screen.getByRole("combobox", { name: "Birthday month" }), "2");
  expect(latest).toMatchObject({ birthdayMonth: 2, birthdayDay: null });
  expect(screen.getByRole("combobox", { name: "Day" }).querySelectorAll("option")).toHaveLength(30);
});
