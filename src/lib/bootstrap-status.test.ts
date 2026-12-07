import { describe, expect, it } from "vitest";
import { hasBaselineBootstrapNotes, isWorkspaceBootstrapReady } from "./bootstrap-status";
import { initialWorkspace } from "./sample-workspace";
import type { Note, Workspace } from "./types";

const now = "2026-06-23T00:00:00.000Z";

function note(title: string, noteType: Note["noteType"]): Note {
  return {
    id: `note-${title.toLowerCase()}`,
    folderPath: "OpenClaw",
    title,
    noteType,
    bodyMd: `# ${title}`,
    frontmatter: {},
    trustState: "approved",
    tags: [],
    sourceRefs: [],
    updatedAt: now
  };
}

function bootstrappedWorkspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    ...initialWorkspace,
    onboardingComplete: true,
    notes: [note("AGENTS.md", "skill")],
    ...overrides
  };
}

describe("bootstrap status", () => {
  it("requires onboarding completion and the single AGENTS.md manager note", () => {
    expect(isWorkspaceBootstrapReady(bootstrappedWorkspace())).toBe(true);
    expect(isWorkspaceBootstrapReady({ ...bootstrappedWorkspace(), onboardingComplete: false })).toBe(false);
    expect(isWorkspaceBootstrapReady({ ...initialWorkspace, onboardingComplete: true })).toBe(false);
  });

  it("accepts lowercase agents.md", () => {
    expect(hasBaselineBootstrapNotes([note("agents.md", "skill")])).toBe(true);
  });

  it("does not count a matching title with the wrong note type", () => {
    expect(hasBaselineBootstrapNotes([note("AGENTS.md", "memory")])).toBe(false);
  });
});
