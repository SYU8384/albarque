import { expect, it } from "vitest";
import { initialWorkspace } from "./sample-workspace";
import { applyWorkspaceContent, mergeStartupWorkspace, type WorkspaceContent } from "./workspace-content";
const content: WorkspaceContent = { notes: [{ ...initialWorkspace.notes[0], id: "full" }], noteFolders: [], memoryCandidates: [], memoryFacts: [], chatMessages: [], sessionItems: { session: [{ id: "item", title: "History", detail: "", status: "monitoring", sourceRefIds: [] }] } };
it("keeps cached Knowledge until refresh without replacing fresh core data", () => {
  const cached = { ...initialWorkspace, notes: [{ ...initialWorkspace.notes[0], id: "cached", title: "Cached notebook" }] };
  const startup = { ...initialWorkspace, contacts: [], notes: [{ ...initialWorkspace.notes[0], id: "agents" }] };
  const result = mergeStartupWorkspace(cached, startup);
  expect(result.notes.map(note => note.id)).toEqual(["cached", "agents"]);
  expect(result.contacts).toBe(startup.contacts);
});
it("enriches content while retaining newer core changes and session metadata", () => {
  const base = { ...initialWorkspace, sessions: [{ ...initialWorkspace.sessions[0], id: "session", items: [] }] };
  const current = { ...base, sessions: [{ ...base.sessions[0], messageCount: 42 }], tasks: [] };
  const result = applyWorkspaceContent(current, content, base);
  expect(result.tasks).toBe(current.tasks);
  expect(result.notes).toBe(content.notes);
  expect(result.sessions[0]).toMatchObject({ messageCount: 42, items: [{ id: "item" }] });
});
it("does not overwrite a note edit completed after content refresh started", () => {
  const base = { ...initialWorkspace };
  const edited = { ...base, notes: [{ ...initialWorkspace.notes[0], id: "edited" }] };
  expect(applyWorkspaceContent(edited, content, base).notes).toBe(edited.notes);
});

it("does not use a stale cached canonical note to bypass server bootstrap repair", () => {
  const cached = { ...initialWorkspace, notes: [{ ...initialWorkspace.notes[0], id: "old-agents", title: "AGENTS.md", noteType: "skill" as const }] };
  const startup = { ...initialWorkspace, notes: [] };
  expect(mergeStartupWorkspace(cached, startup).notes).toEqual([]);
});
