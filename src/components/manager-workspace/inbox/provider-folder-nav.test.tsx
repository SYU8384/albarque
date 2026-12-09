import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../../tests/utils/renderWithIntl";
import { resetMailFoldersForTests, folderSearchQuery, searchFolderId } from "@/lib/mail-folders-client";
import { INBOX_MESSAGE_DRAG_TYPE } from "./inbox-folder-nav";
import { moveTargets } from "./move-to-folder-dialog";
import { ProviderFolderNav, ProviderFolderSelect } from "./provider-folder-nav";
import { resetHiddenFoldersForTests } from "@/components/chrome/sidebar-inbox-slot";

const FOLDER_A = "00000000-0000-4000-8000-00000000000a";
const FOLDER_B = "00000000-0000-4000-8000-00000000000b";
const LABEL = "00000000-0000-4000-8000-00000000000c";
const folders = [
  { id: FOLDER_A, accountId: "acct-1", accountEmail: "me@work.example", name: "Projects", role: "custom" },
  { id: FOLDER_B, accountId: "acct-1", accountEmail: "me@work.example", name: "Archive", role: "archive" },
  { id: LABEL, accountId: "acct-2", accountEmail: "me@gmail.example", name: "Receipts", role: "label" },
];

function serve(list: unknown[]) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ folders: list })));
}

beforeEach(() => { resetMailFoldersForTests(); window.localStorage.clear(); resetHiddenFoldersForTests(); });
afterEach(() => vi.unstubAllGlobals());

describe("ProviderFolderNav", () => {
  it("lists each account's folders and labels and opens one, or goes back on a second click", async () => {
    serve(folders);
    const onPick = vi.fn();
    const { rerender } = renderWithIntl(<ProviderFolderNav activeFolderId={null} onPick={onPick} />, { locale: "en" });
    expect(await screen.findByRole("button", { name: "Receipts" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Mail folders · me@work.example" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Gmail labels · me@gmail.example" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Projects" }));
    expect(onPick).toHaveBeenLastCalledWith(FOLDER_A);
    rerender(<ProviderFolderNav activeFolderId={FOLDER_A} onPick={onPick} />);
    expect(screen.getByRole("button", { name: "Projects" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Projects" }));
    expect(onPick).toHaveBeenLastCalledWith(null);
  });

  it("hides a folder and its subfolders, and lists hidden folders to show again", async () => {
    serve([
      ...folders,
      { id: "00000000-0000-4000-8000-00000000000d", accountId: "acct-1", accountEmail: "me@work.example", name: "Clients", path: "Projects/Clients", role: "custom" },
    ]);
    renderWithIntl(<ProviderFolderNav activeFolderId={null} onPick={vi.fn()} />, { locale: "en" });
    fireEvent.click(await screen.findByRole("button", { name: "Hide Projects from the sidebar" }));
    expect(screen.queryByRole("button", { name: "Projects" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Projects/Clients" })).toBeNull();
    expect(screen.getByRole("button", { name: "Archive" })).toBeInTheDocument();
    expect(window.localStorage.getItem("albarque.sidebar.hiddenFolders")).toBe(FOLDER_A);

    const hidden = screen.getByRole("button", { name: "Hidden (1)" });
    expect(hidden).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(hidden);
    fireEvent.click(screen.getByRole("button", { name: "Show Projects in the sidebar again" }));
    expect(screen.getByRole("button", { name: "Projects" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Projects/Clients" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Hidden/ })).toBeNull();
  });

  it("hides every folder at once and shows them again", async () => {
    serve(folders);
    renderWithIntl(<ProviderFolderNav activeFolderId={null} onPick={vi.fn()} />, { locale: "en" });
    fireEvent.click((await screen.findAllByRole("button", { name: "Hide all mail folders" }))[0]!);
    expect(screen.queryByRole("button", { name: "Projects" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show mail folders (3)" }));
    expect(screen.getByRole("button", { name: "Projects" })).toBeInTheDocument();
  });

  it("deletes a Gmail label only after a warning that names Gmail", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => init?.method === "DELETE"
      ? Response.json({ deleted: { id: LABEL, name: "Receipts" }, removed: 1 })
      : Response.json({ folders: [{ ...folders[2], provider: "gmail" }] }));
    vi.stubGlobal("fetch", fetchMock);
    renderWithIntl(<ProviderFolderNav activeFolderId={null} onPick={vi.fn()} />, { locale: "en" });
    fireEvent.click(await screen.findByRole("button", { name: "Delete Receipts" }));
    expect(screen.getByRole("dialog", { name: "Delete the label “Receipts” in Gmail?" })).toHaveTextContent("Your mail stays in Gmail");
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining(LABEL), expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Delete in Gmail" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(`/api/email/folders/${LABEL}`, { method: "DELETE" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the dialog open with the mailbox's reason when the delete is refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => init?.method === "DELETE"
      ? Response.json({ error: "Move the mail and subfolders out of this folder first." }, { status: 409 })
      : Response.json({ folders: [folders[0]] })));
    renderWithIntl(<ProviderFolderNav activeFolderId={null} onPick={vi.fn()} />, { locale: "en" });
    fireEvent.click(await screen.findByRole("button", { name: "Delete Projects" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete on server" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Move the mail and subfolders out");
    expect(screen.getByRole("button", { name: "Projects" })).toBeInTheDocument();
  });

  it("keeps the open folder listed even when it is hidden", async () => {
    window.localStorage.setItem("albarque.sidebar.hiddenFolders", FOLDER_A);
    serve(folders);
    renderWithIntl(<ProviderFolderNav activeFolderId={FOLDER_A} onPick={vi.fn()} />, { locale: "en" });
    expect(await screen.findByRole("button", { name: "Projects" })).toHaveAttribute("aria-pressed", "true");
  });

  it("shows nothing when no account has folders", async () => {
    serve([]);
    const { container } = renderWithIntl(<ProviderFolderNav activeFolderId={null} onPick={vi.fn()} />, { locale: "en" });
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("moves dropped Inbox rows into the folder", async () => {
    serve(folders);
    const onDrop = vi.fn();
    renderWithIntl(<ProviderFolderNav activeFolderId={null} onPick={vi.fn()} onDropMessages={onDrop} />, { locale: "en" });
    const target = await screen.findByRole("button", { name: "Projects" });
    const dataTransfer = { types: [INBOX_MESSAGE_DRAG_TYPE], getData: () => JSON.stringify(["m1", "m2"]), dropEffect: "" };
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    expect(onDrop).toHaveBeenCalledWith(expect.objectContaining({ id: FOLDER_A, name: "Projects" }), ["m1", "m2"]);
  });
});

describe("folder helpers", () => {
  it("opens a folder as an Inbox search and reads it back", () => {
    expect(searchFolderId(folderSearchQuery(FOLDER_A))).toBe(FOLDER_A);
    expect(searchFolderId("invoice")).toBeNull();
  });

  it("offers only the folders of the one account a selection is in", () => {
    expect(moveTargets(folders, ["acct-1", "acct-1"]).map(f => f.name)).toEqual(["Projects", "Archive"]);
    expect(moveTargets(folders, ["acct-1", "acct-2"])).toEqual([]);
    expect(moveTargets(folders, [undefined])).toEqual([]);
  });
});

describe("folder tree", () => {
  it("nests folders under their parents and shows unread counts", async () => {
    serve([
      { id: FOLDER_A, accountId: "acct-1", accountEmail: "me@work.example", name: "2026", path: "Projects/2026", role: "custom", unread: 3 },
      { id: FOLDER_B, accountId: "acct-1", accountEmail: "me@work.example", name: "Archive", path: "Archive", role: "archive", unread: 0 },
    ]);
    const { container } = renderWithIntl(<ProviderFolderNav activeFolderId={null} onPick={vi.fn()} />, { locale: "en" });
    expect(await screen.findByRole("button", { name: "Projects/2026, 3 unread" })).toHaveTextContent("20263");
    // "Projects" exists only as a parent here, so it is a heading, not a folder to open.
    expect(container.querySelector(".om-provider-folder-parent")).toHaveTextContent("Projects");
    expect(screen.getByRole("button", { name: "Archive" })).toBeInTheDocument();
  });

  it("lets phones pick a folder from a list", async () => {
    serve(folders);
    const onPick = vi.fn();
    renderWithIntl(<ProviderFolderSelect activeFolderId={null} onPick={onPick} />, { locale: "en" });
    const select = await screen.findByRole("combobox", { name: "Folders" });
    fireEvent.change(select, { target: { value: LABEL } });
    expect(onPick).toHaveBeenLastCalledWith(LABEL);
    fireEvent.change(select, { target: { value: "" } });
    expect(onPick).toHaveBeenLastCalledWith(null);
  });
});
