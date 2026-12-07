import React from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceContact } from "@/lib/types";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { RelationshipCardDetail } from "./RelationshipCardDetail";

const organization: WorkspaceContact = {
  id: "org-1",
  label: "Hollin University",
  kind: "other",
  entityType: "organization",
  status: "active",
  notes: "",
  updatedAt: "2026-11-01T00:00:00Z",
};

const person: WorkspaceContact = {
  id: "person-1",
  label: "Clara Prescott",
  kind: "other",
  entityType: "person",
  status: "active",
  email: "prescott@hollin.jp",
  relationshipToUser: "Research collaborator",
  relationshipSummary: "Collaborating on the research workshop.",
  notes: "Prefers a concise agenda.",
  nextFollowUpAt: "2026-11-14T12:00:00.000Z",
  affiliations: [{ id: "role-1", personId: "person-1", organizationId: "org-1", title: "Researcher", status: "current", isPrimary: true, updatedAt: "2026-11-01" }],
  updatedAt: "2026-11-03T00:00:00Z",
};

const payload = {
  relationship: person,
  detail: {
    objectType: "relationship",
    objectId: person.id,
    sourceRefs: [],
    sourceEmails: [{ id: "mail-1", sender: "Clara", subject: "Workshop agenda", receivedAt: "2026-11-03T00:00:00Z", aiSummary: "Clara confirmed the workshop review." }],
    linked: { relationships: [], opportunities: [], projects: [], tasks: [], calendarItems: [] },
    timeline: [],
  },
  relatedProjects: [{ id: "project-1", title: "Research workshop", status: "active", updatedAt: "2026-11-03", sharedEmailCount: 2 }],
  relatedContacts: [],
};

function renderDetail(onPatchFollowUp = vi.fn().mockResolvedValue(undefined), onSave = vi.fn().mockResolvedValue(undefined)) {
  const view = renderWithIntl(<RelationshipCardDetail
    contactId={person.id}
    contacts={[organization, person]}
    onPatchColor={vi.fn().mockResolvedValue(undefined)}
    onPatchFollowUp={onPatchFollowUp}
    onSave={onSave}
    chatOwner="test-owner"
  />);
  return { onPatchFollowUp, onSave, view };
}

describe("RelationshipCardDetail", () => {
  beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState(null, "", "/relationships/person-1");
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(Response.json(payload))));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("integrates details and private context at the top with active-feature links", async () => {
    renderDetail();
    expect(await screen.findByText("Clara Prescott")).toBeInTheDocument();
    expect(screen.getByText("Organization & role")).toBeInTheDocument();
    expect(screen.getByText("Researcher")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hollin University" })).toBeInTheDocument();
    expect(screen.queryByText("Private notes")).not.toBeInTheDocument();
    expect(screen.getByText("Collaborating on the research workshop.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Research workshop.*2 linked emails/ })).toBeInTheDocument();
    expect(screen.queryByText(/opportunities|tasks/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Write email" }));
    expect(window.location.pathname).toBe("/inbox");
    expect(new URLSearchParams(window.location.search).get("to")).toBe("prescott@hollin.jp");
  });

  it("saves and removes follow-up dates through the contact mutation callback", async () => {
    const { onPatchFollowUp } = renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Reschedule" }));
    const input = screen.getByLabelText("Remind me on");
    fireEvent.change(input, { target: { value: "2026-11-20" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save reminder" })); });
    expect(onPatchFollowUp).toHaveBeenCalledWith("person-1", "2026-11-20");

    fireEvent.click(await screen.findByRole("button", { name: "Reschedule" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Remove reminder" })); });
    expect(onPatchFollowUp).toHaveBeenLastCalledWith("person-1", null);
  });

  it("refreshes the timeline in the background when the tab becomes visible again", async () => {
    renderDetail();
    expect(await screen.findByText("Clara Prescott")).toBeInTheDocument();
    const fetchMock = vi.mocked(fetch);
    const before = fetchMock.mock.calls.filter(([url]) => String(url) === "/api/relationships/person-1").length;
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/relationships/person-1").length).toBe(before + 1);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("keeps the profile and edited date visible when saving fails", async () => {
    const onPatchFollowUp = vi.fn().mockRejectedValue(new Error("Could not save follow-up."));
    renderDetail(onPatchFollowUp);
    fireEvent.click(await screen.findByRole("button", { name: "Remind me to follow up" }));
    fireEvent.change(screen.getByLabelText("Remind me on"), { target: { value: "2026-11-20" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save reminder" })); });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save follow-up.");
    expect(screen.getByRole("heading", { name: "Clara Prescott" })).toBeInTheDocument();
    expect(screen.getByLabelText("Remind me on")).toHaveValue("2026-11-20");
  });

  it("edits on the profile and keeps the route on save", async () => {
    const { onSave } = renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Relationship context"), { target: { value: "Research collaborator" } });
    fireEvent.click(screen.getByRole("button", { name: "Save relationship" }));
    await waitFor(() => expect(screen.queryByRole("form", { name: "Edit relationship" })).not.toBeInTheDocument());
    expect(onSave).toHaveBeenCalledWith("person-1", expect.objectContaining({ relationshipSummary: "Research collaborator" }));
    expect(window.location.pathname).toBe("/relationships/person-1");
  });

  it("keeps failed edits on the profile and lets Cancel discard them", async () => {
    const onSave = vi.fn().mockRejectedValue(new Error("offline"));
    renderDetail(undefined, onSave);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Relationship context"), { target: { value: "New context" } });
    fireEvent.click(screen.getByRole("button", { name: "Save relationship" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Your edits are preserved");
    expect(screen.getByLabelText("Relationship context")).toHaveValue("New context");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText(person.relationshipSummary!)).toBeInTheDocument();
    expect(window.location.pathname).toBe("/relationships/person-1");
  });

  it("opens chat in place without sending and retains the draft when closed", async () => {
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Chat with Mina" }));
    fireEvent.change(screen.getByLabelText("Message Mina"), { target: { value: "What should I remember?" } });
    fireEvent.click(screen.getByRole("button", { name: "Close chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Chat with Mina" }));
    expect(screen.getByLabelText("Message Mina")).toHaveValue("What should I remember?");
    expect(window.location.pathname).toBe("/relationships/person-1");
    expect(screen.queryByRole("button", { name: "Ask Manager" })).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: "POST" }));
  });
});
