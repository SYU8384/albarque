import type {
  MemoryCandidate,
  MemoryFact,
  Note,
  RetrievedContext,
  SourceRef,
  Workspace
} from "./types";

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9\s]/g, " ");

const scoreText = (queryTerms: string[], text: string) => {
  const haystack = normalize(text);
  return queryTerms.reduce((score, term) => (haystack.includes(term) ? score + 1 : score), 0);
};

export function getVaultFolders(notes: Note[]) {
  const folders = new Set<string>();

  for (const note of notes) {
    const segments = note.folderPath.split("/").filter(Boolean);
    let path = "";

    for (const segment of segments) {
      path = path ? `${path}/${segment}` : segment;
      folders.add(path);
    }
  }

  return Array.from(folders).sort((a, b) => a.localeCompare(b));
}

export function getCustomNoteFolders(workspace: Workspace) {
  return workspace.noteFolders
    .map((folder) => folder.path)
    .sort((a, b) => a.localeCompare(b));
}

export function retrieveContext(workspace: Workspace, query: string): RetrievedContext {
  const terms = normalize(query)
    .split(/\s+/)
    .filter((term) => term.length > 2);

  const rankedNotes = workspace.notes
    .filter((note) => note.trustState === "approved")
    .map((note) => ({
      note,
      score: scoreText(terms, `${note.title} ${note.folderPath} ${note.bodyMd} ${note.tags.join(" ")}`)
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map(({ note }) => note);

  const sourceRefs = dedupeSourceRefs(rankedNotes.flatMap((note) => note.sourceRefs));
  const noteIds = new Set(rankedNotes.map((note) => note.id));
  const memoryFacts = workspace.memoryFacts.filter((fact) => noteIds.has(fact.noteId));

  return {
    notes: rankedNotes,
    sourceRefs,
    memoryFacts
  };
}

export function approveMemoryCandidate(workspace: Workspace, candidateId: string): Workspace {
  const candidate = workspace.memoryCandidates.find((item) => item.id === candidateId);

  if (!candidate || candidate.state !== "pending") {
    return workspace;
  }

  const approvedAt = new Date().toISOString();
  const noteId = `note-${candidate.id}`;
  const note: Note = {
    id: noteId,
    folderPath: candidate.suggestedFolder,
    title: candidate.title,
    noteType: inferNoteType(candidate.suggestedFolder),
    bodyMd: candidate.body,
    frontmatter: {
      createdBy: "agent",
      trustState: "approved"
    },
    trustState: "approved",
    tags: ["memory", "approved"],
    sourceRefs: candidate.sourceRefs,
    updatedAt: approvedAt
  };

  const memoryFact: MemoryFact = {
    id: `fact-${candidate.id}`,
    text: candidate.body.replace(/^#+\s*/gm, "").split("\n")[0],
    noteId,
    sourceRefIds: candidate.sourceRefs.map((source) => source.id),
    approvedAt
  };

  return {
    ...workspace,
    notes: [note, ...workspace.notes],
    memoryFacts: [memoryFact, ...workspace.memoryFacts],
    memoryCandidates: workspace.memoryCandidates.map((item) =>
      item.id === candidateId ? { ...item, state: "approved" } : item
    )
  };
}

export function rejectMemoryCandidate(workspace: Workspace, candidateId: string): Workspace {
  return {
    ...workspace,
    memoryCandidates: workspace.memoryCandidates.map((item) =>
      item.id === candidateId ? { ...item, state: "rejected" } : item
    )
  };
}

export function draftAnswer(question: string, context: RetrievedContext) {
  const firstNote = context.notes[0];

  if (!firstNote) {
    return {
      body:
        "I do not have enough approved memory for that yet. I can still inspect new routed emails and create a working note for review.",
      citations: []
    };
  }

  const sourceLabels = context.sourceRefs.map((source) => source.label).slice(0, 3);
  const facts = context.memoryFacts.map((fact) => fact.text).slice(0, 2);

  return {
    body: [
      `Based on ${firstNote.title}, the most relevant context is in ${firstNote.folderPath}.`,
      facts.length > 0 ? `Trusted memory: ${facts.join(" ")}` : "This is still working memory, so I would keep it visible for review.",
      `For "${question}", I would use ${sourceLabels.length > 0 ? sourceLabels.join(", ") : "the open note"} as the source trail before drafting a reply.`
    ].join("\n\n"),
    citations: context.sourceRefs
  };
}

function dedupeSourceRefs(sourceRefs: SourceRef[]) {
  const seen = new Set<string>();
  const deduped: SourceRef[] = [];

  for (const source of sourceRefs) {
    if (!seen.has(source.id)) {
      seen.add(source.id);
      deduped.push(source);
    }
  }

  return deduped;
}

function inferNoteType(folderPath: string): Note["noteType"] {
  const root = folderPath.split("/")[0]?.toLowerCase();

  if (root === "sponsors") return "sponsor";
  if (root === "brands") return "brand";
  if (root === "campaigns") return "campaign";
  if (root === "people") return "person";
  if (root === "rates") return "rate";
  if (root === "rules") return "rule";
  if (root === "tasks") return "task";
  if (root === "archive") return "archive";

  return "inbox";
}

export function pendingCandidates(candidates: MemoryCandidate[]) {
  return candidates.filter((candidate) => candidate.state === "pending");
}
