import { expect, it } from "vitest";
import { newestProjectFiles, sortedObjectives, uniqueProjectFiles } from "./project-workspace";
import type { WorkspaceProjectMilestone } from "./types";
const objective = (id: string, patch: Partial<WorkspaceProjectMilestone> = {}): WorkspaceProjectMilestone => ({ id, projectId: "p", title: id, status: "open", sortOrder: 0, updatedAt: "2026-11-08T00:00:00Z", ...patch });
it("sorts open objectives by deadline and completed objectives last, excluding archived and deleted", () => {
 const items = [objective("done", { status: "done", completedAt: "2026-11-08T00:00:00Z" }), objective("later", { dueAt: "2026-11-20" }), objective("early", { dueAt: "2026-11-12" }), objective("undated"), objective("archived", { archivedAt: "2026-11-08" }), objective("legacy", { status: "dismissed" }), objective("deleted", { deletedAt: "2026-11-08" })];
 expect(sortedObjectives(items).map(x => x.id)).toEqual(["early", "later", "undated", "done"]);
 expect(sortedObjectives(items, true).map(x => x.id)).toEqual(["archived", "legacy"]);
 expect(items[0].id).toBe("done");
});
it("sorts every attachment by its email timestamp, groups ties, and puts missing or invalid dates last", () => {
 const history = { emails: [{ id: "old", receivedAt: "2026-10-01T00:00:00Z" }, { id: "new", receivedAt: "2026-11-08T01:00:00Z" }, { id: "invalid", receivedAt: "bad" }], files: [{ id: "a", messageId: "old", filename: "2099.docx" }, { id: "b", messageId: "new", filename: "Draft.docx" }, { id: "c", messageId: "missing", filename: "a" }, { id: "d", messageId: "new", filename: "Data.xlsx" }, { id: "e", messageId: "invalid", filename: "b" }] };
 expect(newestProjectFiles(history as never).map(x => x.id)).toEqual(["d", "b", "a", "e", "c"]);
 expect(history.files[0].id).toBe("a");
});
it("deduplicates multiple files sharing the same messageId and filename", () => {
 const files = [
  { id: "ghost-1", messageId: "m1", filename: "paper.docx" },
  { id: "stored-1", messageId: "m1", filename: "paper.docx" },
  { id: "other", messageId: "m1", filename: "data.xlsx" },
  { id: "m2-paper", messageId: "m2", filename: "paper.docx" }
 ];
 expect(uniqueProjectFiles(files).map(f => f.id)).toEqual(["ghost-1", "other", "m2-paper"]);
});
it("deduplicates replayed files in newestProjectFiles", () => {
 const history = {
  emails: [{ id: "m1", receivedAt: "2026-11-08T01:00:00Z" }],
  files: [
   { id: "f1", messageId: "m1", filename: "paper.docx" },
   { id: "f2", messageId: "m1", filename: "paper.docx" },
   { id: "f3", messageId: "m1", filename: "paper.docx" }
  ]
 };
 expect(newestProjectFiles(history as never)).toHaveLength(1);
 expect(newestProjectFiles(history as never)[0].id).toBe("f1");
});