import React from "react";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { WorkspaceContact } from "@/lib/types";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { RelationshipCard } from "./RelationshipCard";

const organization: WorkspaceContact = {
  id: "org-1",
  label: "School of Urban Studies & Economics",
  kind: "other",
  entityType: "organization",
  status: "active",
  notes: "",
  updatedAt: "2026-10-17T00:00:00Z",
};

const contact: WorkspaceContact = {
  id: "contact-1",
  label: "Clara Prescott",
  kind: "other",
  entityType: "person",
  status: "active",
  email: "prescott@hollin.jp",
  phone: "+81 90 0000 0000",
  organization: "Legacy organization text",
  relationshipToUser: "Research collaborator",
  affiliations: [{
    id: "affiliation-1",
    personId: "contact-1",
    organizationId: organization.id,
    title: "Professor of Urban Studies",
    status: "current",
    isPrimary: true,
    updatedAt: "2026-10-17T00:00:00Z",
  }],
  relationshipSummary: "Email-derived narrative that does not belong on the overview row.",
  notes: "Private notes remain off the overview row.",
  updatedAt: "2026-10-17T00:00:00Z",
};

function member(name: string, title: string): WorkspaceContact {
  return {
    id: `person-${name}`,
    label: name,
    kind: "other",
    entityType: "person",
    status: "active",
    notes: "",
    affiliations: [{
      id: `affiliation-${name}`,
      personId: `person-${name}`,
      organizationId: "org-card",
      title,
      status: "current",
      isPrimary: true,
      updatedAt: "2026-10-17T00:00:00Z",
    }],
    updatedAt: "2026-10-17T00:00:00Z",
  };
}

describe("RelationshipCard", () => {
  it("shows a compact person row without private or email-derived narrative", () => {
    renderWithIntl(<RelationshipCard contact={contact} allContacts={[organization, contact]} onOpen={() => {}} onPatchColor={() => {}} />);
    const identity = screen.getByText("Professor of Urban Studies · School of Urban Studies & Economics");
    expect(identity).toHaveAttribute("title", "Professor of Urban Studies · School of Urban Studies & Economics");
    expect(screen.getByText("Clara Prescott")).toBeInTheDocument();
    expect(screen.queryByText("Legacy organization text")).not.toBeInTheDocument();
    expect(screen.queryByText(contact.relationshipSummary!)).not.toBeInTheDocument();
    expect(screen.queryByText(contact.notes)).not.toBeInTheDocument();
    expect(screen.queryByText("active")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "More actions for Clara Prescott" })).toBeInTheDocument();
  });

  it("shows the latest dated interaction and follow-up without expanding the row", () => {
    renderWithIntl(<RelationshipCard
      contact={{ ...contact, nextFollowUpAt: "2026-11-14T12:00:00.000Z" }}
      activity={[{ id: "mail", summary: "Shared the seminar agenda", occurredAt: "2026-10-17T12:00:00Z" }]}
      onOpen={() => {}}
      onPatchColor={() => {}}
    />);
    expect(screen.getByText("Shared the seminar agenda")).toBeInTheDocument();
    expect(screen.getByText("Oct 17 · Email")).toBeInTheDocument();
    expect(screen.getByText("Follow up")).toBeInTheDocument();
    expect(screen.getByText("Nov 14")).toBeInTheDocument();
  });

  it("shows organization context and a compact current-member preview", () => {
    const org: WorkspaceContact = {
      ...organization,
      id: "org-card",
      label: "Faculty of Urban Studies and Economics",
      location: "Tokyo, Japan",
      relationshipSummary: "Email-derived organization narrative",
    };
    const former = member("Former Person", "Former professor");
    former.affiliations = former.affiliations!.map(affiliation => ({ ...affiliation, status: "former" as const }));
    const members = ["Alice", "Bob", "Carol"].map(name => member(name, "Professor"));
    renderWithIntl(<RelationshipCard contact={org} allContacts={[org, ...members, former]} onOpen={() => {}} onPatchColor={() => {}} />);
    expect(screen.getByText("Tokyo, Japan")).toBeInTheDocument();
    expect(screen.getByText("Alice, Bob")).toBeInTheDocument();
    expect(screen.getByText("3 people")).toBeInTheDocument();
    expect(screen.queryByText("Carol")).not.toBeInTheDocument();
    expect(screen.queryByText("Former Person")).not.toBeInTheDocument();
    expect(screen.queryByText(org.relationshipSummary!)).not.toBeInTheDocument();
  });

  it("opens color actions from an explicit overflow trigger and opens the profile from the row", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const onPatchColor = vi.fn().mockResolvedValue(undefined);
    renderWithIntl(<RelationshipCard contact={contact} allContacts={[organization, contact]} onOpen={onOpen} onPatchColor={onPatchColor} />);
    const trigger = screen.getByRole("button", { name: "More actions for Clara Prescott" });
    await user.click(trigger);
    expect(screen.getByRole("dialog", { name: "Pick frame color" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Use Blue" }));
    expect(onPatchColor).toHaveBeenCalledWith("contact-1", "--blue");
    expect(screen.queryByRole("dialog", { name: "Pick frame color" })).not.toBeInTheDocument();
    await user.click(trigger);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Pick frame color" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Open Clara Prescott" }));
    expect(onOpen).toHaveBeenCalledWith("contact-1");
  });
});
