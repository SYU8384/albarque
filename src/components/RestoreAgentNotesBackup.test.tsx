import React from "react";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RestoreAgentNotesBackup } from "./RestoreAgentNotesBackup";
import { renderWithIntl } from "../../tests/utils/renderWithIntl";

describe("RestoreAgentNotesBackup", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("loads backups on demand and restores a selected version only after confirmation", async () => {
    const backupPath = "OpenClaw/_backup_2026-06-21T12-00-00-000Z";
    const restoredNote = { id: "agents", bodyMd: "# Restored", updatedAt: "2026-11-13T00:00:00.000Z" };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ backups: [{ backupPath, updatedAt: "2026-06-21T12:00:00.000Z" }] }))
      .mockResolvedValueOnce(Response.json({ restoredNote }));
    const onRestore = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderWithIntl(<RestoreAgentNotesBackup onRestore={onRestore} />);

    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Restore manager note" }));
    await userEvent.click(await screen.findByRole("button", { name: /Backup from/ }));
    const confirm = screen.getByRole("dialog", { name: "Restore this version?" });
    expect(within(confirm).getByText(/A copy of the current version will be saved first/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await userEvent.click(within(confirm).getByRole("button", { name: "Restore" }));

    expect(await screen.findByText(/Manager note restored/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenLastCalledWith("/api/workspace/canonical-note-backups/restore", expect.objectContaining({
      method: "POST", body: JSON.stringify({ backupPath })
    }));
    expect(onRestore).toHaveBeenCalledWith(restoredNote);
  });

  it("explains when no current manager note backups are available", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ backups: [] })));
    renderWithIntl(<RestoreAgentNotesBackup onRestore={vi.fn()} />);

    await userEvent.click(screen.getByRole("button", { name: "Restore manager note" }));
    expect(await screen.findByText("No backups of the current manager note are available.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restore" })).not.toBeInTheDocument();
  });
});
