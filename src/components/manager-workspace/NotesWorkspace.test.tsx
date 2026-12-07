import { useState } from "react";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { NotesWorkspace } from "./NotesWorkspace";
import { NoteEditor } from "./NoteEditor";
import { localNoteDate } from "@/lib/notes";
import { applyWorkspaceMutationResult, type WorkspaceMutationCommand, type WorkspaceMutationResult } from "@/lib/workspace-mutations";
import type { Note, Workspace } from "@/lib/types";
import { initialWorkspace } from "@/lib/sample-workspace";

const manager = vi.hoisted(() => ({ value: {} }));
vi.mock("./ManagerWorkspaceProvider", () => ({ useManagerWorkspace: () => manager.value }));

function makeNote(patch: Partial<Note> = {}): Note {
  return { id: "sample", title: "Project notes", folderPath: "Projects", noteType: "user", trustState: "working",
    frontmatter: {}, tags: [], sourceRefs: [], updatedAt: "2026-11-06T00:00:00Z", bodyMd: "## Agenda\n\nReview **progress**.", ...patch };
}

function mockWorkspace(notes: Note[], calls = vi.fn(), noteFolders: Workspace["noteFolders"] = [], requestedNoteId?: string) {
  function Harness() {
    const [workspace, setWorkspace] = useState<Workspace>({ ...initialWorkspace, notes, noteFolders });
    const [active, setActiveNoteId] = useState<string>();
    manager.value = {
      workspace, activeNote: workspace.notes.find(note => note.id === active), setActiveNoteId,
      persistWorkspaceMutation: async (command: WorkspaceMutationCommand) => {
        calls(command);
        const result: WorkspaceMutationResult = { appliedRefs: [] };
        if (command.action === "open_daily_note") {
          const existing = workspace.notes.find(note => note.id === "daily");
          result.note = existing ?? makeNote({ id: "daily", title: command.date, folderPath: "Daily notes", bodyMd: "", frontmatter: { dailyDate: command.date } });
          result.created = !existing;
        }
        setWorkspace(value => applyWorkspaceMutationResult(value, command, result));
        return result;
      },
    };
    return <NotesWorkspace requestedNoteId={requestedNoteId} notes={workspace.notes.filter(note => note.trustState !== "archived")} />;
  }
  return renderWithIntl(<Harness />);
}

beforeEach(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  }
});
afterEach(() => vi.unstubAllGlobals());

describe("Notes workspace", () => {
  it("opens a note's saved version from its context menu without changing the editable note", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ versions: [{ version: 1, title: "Old title", saved_at: "2026-11-01T14:00:00Z" }], next: null })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: { body_md: "Earlier Markdown" } })));
    vi.stubGlobal("fetch", fetcher);
    const save = vi.fn();
    mockWorkspace([makeNote()], save);
    fireEvent.contextMenu(screen.getByRole("button", { name: "Project notes" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Version history" }));
    const dialog = within(screen.getByRole("dialog", { name: "Version history" }));
    const previous = await dialog.findByRole("option", { name: /Old title/ });
    fireEvent.change(dialog.getByRole("combobox"), { target: { value: previous.getAttribute("value") } });
    expect(await dialog.findByText("Earlier Markdown")).toBeVisible();
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Version history" })).toBeNull();
  });
  it("opens the cited note and lets the user select a different note afterwards", () => {
    mockWorkspace([makeNote(), makeNote({ id: "cv", title: "Academic CV" })], vi.fn(), [], "cv");
    expect(screen.getByRole("heading", { name: "Academic CV" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Project notes" }));
    expect(screen.getByRole("heading", { name: "Project notes" })).toBeVisible();
  });

  it("keeps legacy managed memory folders out of Notes", () => {
    mockWorkspace([], vi.fn(), [
      { id: "legacy-root", path: "OpenClaw", createdBy: "agent" },
      { id: "legacy-backup", path: "OpenClaw/_backup_single_agents_migration", createdBy: "agent" },
      { id: "regeneration-backup", path: "OpenClaw/_backup_2026-11-09T00-00-00-000Z", createdBy: "agent" },
      { id: "research", path: "Research", createdBy: "user" },
    ]);
    expect(screen.queryByRole("button", { name: "OpenClaw" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /_backup_/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Research" })).toBeInTheDocument();
  });

  it("preserves user-created folders and ordinary notes under the legacy path", () => {
    mockWorkspace([makeNote({ folderPath: "OpenClaw/Research" })], vi.fn(), [
      { id: "legacy-root", path: "OpenClaw", createdBy: "agent" },
      { id: "nested-research", path: "OpenClaw/Research", createdBy: "user" },
      { id: "user-backup", path: "OpenClaw/_backup_mine", createdBy: "user" },
    ]);
    expect(screen.getByRole("button", { name: "Project notes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Research" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "_backup_mine" })).toBeInTheDocument();
  });

  it("searches visible note titles, paths and Markdown while retaining the open note", () => {
    mockWorkspace([
      makeNote(),
      makeNote({ id: "minutes", title: "Minutes", folderPath: "Meetings/North", bodyMd: "Confirm room capacity." }),
      makeNote({ id: "hidden", title: "Archived capacity", bodyMd: "Confirm room capacity.", trustState: "archived" }),
    ]);
    const search = screen.getByRole("searchbox", { name: "Search notes" });
    fireEvent.change(search, { target: { value: "  North CAPACITY  " } });
    expect(screen.getByText("1 result")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Project notes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Minutes Meetings/North" }));
    expect(screen.getByRole("heading", { name: "Minutes" })).toBeInTheDocument();
    fireEvent.change(search, { target: { value: "archived capacity" } });
    expect(screen.getByText("No notes match your search.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(search).toHaveFocus();
    expect(screen.getByRole("button", { name: "Project notes" })).toBeInTheDocument();
  });

  it("labels legacy root notes consistently in search results", () => {
    mockWorkspace([makeNote({ folderPath: "/" })]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search notes" }), { target: { value: "project" } });
    expect(screen.getByRole("button", { name: "Project notes All notes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Actions for Project notes" }));
    expect(screen.queryByRole("menuitem", { name: "Move to folder" })).not.toBeInTheDocument();
  });

  it("sorts notes in a folder while retaining the open note", () => {
    mockWorkspace([
      makeNote({ id: "minutes", title: "Zulu", updatedAt: "2026-11-08T00:00:00Z" }),
      makeNote({ title: "Alpha" }),
    ]);
    const sidebar = within(screen.getByRole("complementary", { name: "All notes" }));
    const titles = () => sidebar.getAllByRole("button", { name: /^(Alpha|Zulu)$/ }).map(element => element.textContent);
    expect(titles()).toEqual(["Zulu", "Alpha"]);
    fireEvent.change(sidebar.getByRole("combobox", { name: "Sort notes" }), { target: { value: "title" } });
    expect(titles()).toEqual(["Alpha", "Zulu"]);
    expect(screen.getByRole("heading", { name: "Zulu" })).toBeInTheDocument();
  });

  it("moves a note with its existing identity and undoes the folder change", async () => {
    const calls = vi.fn();
    mockWorkspace([makeNote()], calls, [
      { id: "research", path: "Research", createdBy: "user" },
      { id: "legacy", path: "OpenClaw/_backup_previous", createdBy: "agent" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Actions for Project notes" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to folder" }));
    const destination = screen.getByRole("combobox", { name: "Destination folder" });
    expect(within(destination).queryByRole("option", { name: /OpenClaw|Projects/ })).not.toBeInTheDocument();
    fireEvent.change(destination, { target: { value: "Research" } });
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    await screen.findByText("Note moved.");
    expect(calls).toHaveBeenLastCalledWith({ action: "apply", mutation: { kind: "update_note", noteId: "sample", patch: { folderPath: "Research" } } });
    expect(screen.getByRole("heading", { name: "Agenda" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Actions for All notes" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Undo" }));
    await waitFor(() => expect(calls).toHaveBeenLastCalledWith({ action: "apply", mutation: { kind: "update_note", noteId: "sample", patch: { folderPath: "Projects" } } }));
  });

  it("opens one local-date note in Daily notes, including on repeated clicks", async () => {
    const calls = vi.fn();
    mockWorkspace([], calls);
    const today = screen.getByRole("button", { name: "Today’s note" });
    fireEvent.click(today);
    await screen.findByRole("heading", { name: localNoteDate() });
    expect(screen.getByRole("button", { name: "Daily notes", expanded: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: `Actions for ${localNoteDate()}` }));
    expect(screen.queryByRole("menuitem", { name: "Move to folder" })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(await screen.findByRole("textbox", { name: "Editing line 1" })).toHaveValue("");
    await waitFor(() => expect(today).toBeEnabled());
    fireEvent.click(today);
    await screen.findByText("Opened today’s note.");
    expect(screen.getAllByRole("button", { name: localNoteDate() })).toHaveLength(1);
    expect(calls).toHaveBeenLastCalledWith({ action: "open_daily_note", date: localNoteDate() });
  });

  it("adds an empty folder and persists undo and redo from the root menu", async () => {
    const calls = vi.fn();
    mockWorkspace([], calls);
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Folder name" }), { target: { value: "Research" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await screen.findByRole("button", { name: "Research", expanded: true });
    const root = screen.getByRole("button", { name: "Actions for All notes" });
    fireEvent.click(root);
    fireEvent.click(screen.getByRole("menuitem", { name: "Undo" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Research" })).not.toBeInTheDocument());
    expect(calls).toHaveBeenLastCalledWith({ action: "delete_note_folder", path: "Research" });
    fireEvent.click(root);
    fireEvent.click(screen.getByRole("menuitem", { name: "Redo" }));
    await screen.findByRole("button", { name: "Research" });
  });

  it("groups context actions and restores the original note trust state after deletion", async () => {
    const calls = vi.fn();
    mockWorkspace([makeNote({ trustState: "approved" })], calls);
    fireEvent.contextMenu(screen.getByRole("button", { name: "Project notes" }));
    const menu = screen.getByRole("menu", { name: "Project notes" });
    expect(within(menu).getAllByRole("menuitem").map(item => item.textContent)).toEqual([
      "Copy", "Rename", "Move to folder", "Version history", "Export Markdown", "Undo", "Redo", "Delete note",
    ]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Delete note" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByText("No notes yet");
    fireEvent.click(screen.getByRole("button", { name: "Actions for All notes" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Undo" }));
    await screen.findByRole("heading", { name: "Project notes" });
    expect(calls).toHaveBeenLastCalledWith({ action: "update_note_trust", noteId: "sample", trustState: "approved" });
  });
});

describe("Note editor", () => {
  it("renders Markdown in Read, exposes just the active line in Edit, and saves from Source", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderWithIntl(<NoteEditor note={makeNote()} onDraft={vi.fn()} onSave={onSave} />);
    expect(screen.getByText("progress").tagName).toBe("STRONG");
    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    expect(screen.getByRole("textbox", { name: "Source" })).toHaveValue("## Agenda\n\nReview **progress**.");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Read" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "Read" }), { key: "e", ctrlKey: true });
    expect(screen.getByRole("textbox", { name: "Editing line 1" })).toHaveValue("## Agenda");
    expect(screen.getByText("progress").tagName).toBe("STRONG");
    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    const source = screen.getByRole("textbox", { name: "Source" });
    fireEvent.change(source, { target: { value: "## Changed" } });
    fireEvent.keyDown(source, { key: "s", ctrlKey: true });
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("## Changed"));
    fireEvent.click(screen.getByRole("button", { name: "Formatting guide" }));
    expect(screen.getByRole("dialog", { name: "Formatting guide" })).toBeVisible();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Shortcuts" }));
    expect(screen.getByRole("dialog", { name: "Shortcuts" })).toBeVisible();
  });

  it("keeps AI output separate until Insert below is chosen", async () => {
    const onDraft = vi.fn(), onSave = vi.fn();
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ suggestion: "- [ ] Review" })));
    vi.stubGlobal("fetch", fetcher);
    renderWithIntl(<NoteEditor note={makeNote()} onDraft={onDraft} onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: "AI" }));
    fireEvent.click(screen.getByRole("button", { name: "Extract tasks" }));
    const insert = await screen.findByRole("button", { name: "Insert below" });
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ action: "extract_tasks", text: makeNote().bodyMd });
    expect(onDraft).not.toHaveBeenCalled();
    fireEvent.click(insert);
    expect(onDraft).toHaveBeenCalledWith(expect.stringContaining("- [ ] Review"));
    expect(onSave).not.toHaveBeenCalled();
  });
});
