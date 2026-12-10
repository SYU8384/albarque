import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, screen, within } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { ReleaseNotesBellButton, ReleaseNotesSheet } from "./ReleaseNotesSheet";
import { RELEASE_NOTES_SEEN_KEY, useReleaseNotes } from "@/lib/hooks/useReleaseNotes";
import { releaseNotesKey, visibleReleaseNotes, type ReleaseNote } from "@/lib/release-notes";

vi.mock("react-dom", async () => {
  const actual = await vi.importActual<typeof import("react-dom")>("react-dom");
  return { ...actual, createPortal: (node: React.ReactNode) => node };
});

const text = (en: string, ja = `${en} JA`) => ({ en, "zh-CN": `${en} ZH`, ja });
const ledger: ReleaseNote[] = [
  { version: "0.2.0", date: null, title: text("Coming next"), highlights: [{ kind: "feature", text: text("A new thing") }] },
  {
    version: "0.1.5",
    date: "2026-12-10",
    title: text("Extensions", "拡張機能"),
    highlights: [
      { kind: "fix", text: text("A fix", "修正しました") },
      { kind: "feature", text: text("A feature", "新しい機能") }
    ]
  }
];

afterEach(() => window.localStorage.clear());

describe("ReleaseNotesSheet", () => {
  it("groups each version's highlights and marks the new one", () => {
    renderWithIntl(<ReleaseNotesSheet open onClose={() => undefined} notes={visibleReleaseNotes("0.1.5", ledger)} newVersion="0.1.5" />, { locale: "en" });
    const dialog = screen.getByRole("dialog", { name: "Release notes" });
    expect(within(dialog).queryByText("Coming next")).not.toBeInTheDocument();
    const entry = dialog.querySelector('[data-version="0.1.5"]') as HTMLElement;
    expect(within(entry).getByText("Version 0.1.5")).toBeInTheDocument();
    expect(within(entry).getByText("New")).toBeInTheDocument();
    const groups = within(entry).getAllByRole("heading", { level: 3 }).map(node => node.textContent);
    expect(groups).toEqual(["Features", "Fixes"]);
    expect(within(entry).getByRole("link", { name: "View on GitHub" })).toHaveAttribute("href", "https://github.com/SYU8384/albarque/releases/tag/v0.1.5");
  });

  it("shows a preview's upcoming notes without a release link, in Japanese", () => {
    renderWithIntl(<ReleaseNotesSheet open onClose={() => undefined} notes={visibleReleaseNotes("0.2.0-beta.1", ledger)} />, { locale: "ja" });
    const upcoming = document.querySelector('[data-version="0.2.0"]') as HTMLElement;
    expect(within(upcoming).getByText("このプレビュー版に含まれます")).toBeInTheDocument();
    expect(within(upcoming).queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("拡張機能")).toBeInTheDocument();
    expect(screen.getByText("修正しました")).toBeInTheDocument();
  });

  it("says when there are no notes", () => {
    renderWithIntl(<ReleaseNotesSheet open onClose={() => undefined} notes={[]} />, { locale: "zh-CN" });
    expect(screen.getByText("暂无更新日志。")).toBeInTheDocument();
  });
});

describe("ReleaseNotesBellButton", () => {
  it("shows a dot only while notes are unread", () => {
    const { container, rerender } = renderWithIntl(<ReleaseNotesBellButton hasNew label="Open release notes" onClick={() => undefined} />, { locale: "en" });
    expect(container.querySelector(".om-release-bell-dot")).toBeInTheDocument();
    rerender(<ReleaseNotesBellButton hasNew={false} label="Open release notes" onClick={() => undefined} />);
    expect(container.querySelector(".om-release-bell-dot")).not.toBeInTheDocument();
  });
});

describe("useReleaseNotes", () => {
  it("is new until marked seen, and stays seen across restarts", () => {
    const { result, unmount } = renderHook(() => useReleaseNotes("0.1.5"));
    expect(result.current.hasNew).toBe(true);
    expect(result.current.newVersion).toBe(result.current.notes[0].version);
    act(() => result.current.markSeen());
    expect(result.current.hasNew).toBe(false);
    expect(window.localStorage.getItem(RELEASE_NOTES_SEEN_KEY)).toBe(releaseNotesKey(result.current.notes));
    unmount();
    expect(renderHook(() => useReleaseNotes("0.1.5")).result.current.hasNew).toBe(false);
  });

  it("is new again after an update", () => {
    window.localStorage.setItem(RELEASE_NOTES_SEEN_KEY, "0.1.0:1");
    expect(renderHook(() => useReleaseNotes("0.1.5")).result.current.hasNew).toBe(true);
  });
});
