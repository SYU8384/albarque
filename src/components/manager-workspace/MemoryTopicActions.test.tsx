import React from "react";
import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import type { CanonicalMemoryEntry } from "@/lib/types";
import { MemoryTopicActions } from "./MemoryTopicActions";
const entry = { id: "saved", revision: 4, bodyMd: "User prefers concise answers." } as CanonicalMemoryEntry;
describe("automatic saved-memory controls", () => {
  it("undoes only the current automatic revision", async () => {
    const patch = vi.fn(async () => {}); renderWithIntl(<MemoryTopicActions entry={entry} automatic busy={false} onPatch={patch} />);
    await userEvent.click(screen.getByRole("button", { name: "Undo automatic save" })); expect(patch).toHaveBeenCalledWith("saved", { status: "deleted", expectedRevision: 4 }, "Memory updated.");
  });
  it("preserves edited text on a stale write", async () => {
    const patch = vi.fn(async () => { throw new Error("MEMORY_STALE_REVIEW"); }); renderWithIntl(<MemoryTopicActions entry={entry} automatic={false} busy={false} onPatch={patch} />);
    await userEvent.click(screen.getByRole("button", { name: "Edit" })); await userEvent.clear(screen.getByLabelText("Edit saved memory")); await userEvent.type(screen.getByLabelText("Edit saved memory"), "User prefers detailed answers."); await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("MEMORY_STALE_REVIEW"); expect(screen.getByLabelText("Edit saved memory")).toHaveValue("User prefers detailed answers."); expect(screen.queryByRole("button", { name: "Undo automatic save" })).toBeNull();
  });
});
