import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import type { CanonicalMemoryEntry } from "@/lib/types";
import { MemoryConflictAnswer } from "./MemoryConflictAnswer";
const fetchMock = vi.fn();
const entry = { id: "review", revision: 3, bodyMd: "Claim A GSPS; Claim B SPSE.", reconciliation: { kind: "conflict" } } as CanonicalMemoryEntry;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
describe("answering memory conflicts", () => {
  it("answers, edits a preview, and saves with its receipt", async () => {
    const reload = vi.fn(async () => {}); fetchMock.mockResolvedValueOnce(json({ preview: { token: "receipt", title: "Program", bodyMd: "The program is GSPS." } })).mockResolvedValueOnce(json({ status: "active" }));
    renderWithIntl(<MemoryConflictAnswer entry={entry} busy={false} onSaved={reload} onDiscard={() => {}} />);
    expect(screen.queryByRole("button", { name: /^Remember$/ })).toBeNull();
    await userEvent.type(screen.getByLabelText("Your answer"), "My doctoral program is GSPS.");
    await userEvent.click(screen.getByRole("button", { name: "Preview corrected memory" }));
    await userEvent.clear(await screen.findByLabelText("Corrected memory")); await userEvent.type(screen.getByLabelText("Corrected memory"), "Doctoral program: GSPS, urban studies.");
    await userEvent.click(screen.getByRole("button", { name: "Save corrected memory" }));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ token: "receipt", expectedRevision: 3, bodyMd: "Doctoral program: GSPS, urban studies." }); expect(reload).toHaveBeenCalledOnce();
  });
  it("retains answers and previews on a stale save and while deferring", async () => {
    const reload = vi.fn(async () => {}); fetchMock.mockResolvedValueOnce(json({ preview: { token: "receipt", title: "Program", bodyMd: "Program is GSPS." } })).mockResolvedValueOnce(json({ error: "MEMORY_STALE_REVIEW" }, 409));
    renderWithIntl(<MemoryConflictAnswer entry={entry} busy={false} onSaved={reload} onDiscard={() => {}} />);
    await userEvent.type(screen.getByLabelText("Your answer"), "GSPS"); await userEvent.click(screen.getByRole("button", { name: "Preview corrected memory" }));
    await userEvent.click(await screen.findByRole("button", { name: "Save corrected memory" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("MEMORY_STALE_REVIEW"); expect(screen.getByLabelText("Your answer")).toHaveValue("GSPS"); expect(screen.getByLabelText("Corrected memory")).toHaveValue("Program is GSPS."); expect(reload).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Later" })); await userEvent.click(screen.getByRole("button", { name: "Continue answering" })); expect(screen.getByLabelText("Your answer")).toHaveValue("GSPS");
  });
  it("shows focused clarification without a save button", async () => {
    fetchMock.mockResolvedValueOnce(json({ preview: null, question: "Which is your enrolled program?" }));
    renderWithIntl(<MemoryConflictAnswer entry={entry} busy={false} onSaved={async () => {}} onDiscard={() => {}} />);
    await userEvent.type(screen.getByLabelText("Your answer"), "Both"); await userEvent.click(screen.getByRole("button", { name: "Preview corrected memory" })); expect(await screen.findByRole("status")).toHaveTextContent("Which is your enrolled program?"); expect(screen.queryByRole("button", { name: "Save corrected memory" })).toBeNull();
  });
});
