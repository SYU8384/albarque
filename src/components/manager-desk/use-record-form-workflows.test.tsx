import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { emptyContactForm } from "./shared";
import { useContactWorkflow } from "./use-record-form-workflows";
import type { WorkspaceContact } from "@/lib/types";

function makeCore() {
  return {
    persistWorkspaceMutation: vi.fn().mockResolvedValue(undefined),
    setAgentStatus: vi.fn(),
  };
}

const person: WorkspaceContact = {
  id: "person-1",
  label: "Clara Prescott",
  kind: "other",
  entityType: "person",
  status: "active",
  email: "prescott@hollin.jp",
  phone: "+81 90 0000 0000",
  relationshipToUser: "Research collaborator",
  location: null,
  notes: "",
  updatedAt: "2026-10-17T00:00:00Z",
};

describe("useContactWorkflow", () => {
  it("saves the structured card fields for a person", async () => {
    const core = makeCore();
    const { result } = renderHook(() => useContactWorkflow(core as never));

    act(() => {
      result.current.setContactForm({
        ...emptyContactForm,
        label: "Clara Prescott",
        email: "prescott@hollin.jp",
        phone: "+81 90 0000 0000",
        relationshipToUser: "Research collaborator",
      });
    });
    await act(async () => {
      await result.current.createContact();
    });

    expect(core.persistWorkspaceMutation).toHaveBeenCalledWith({
      action: "apply",
      mutation: {
        kind: "create_contact",
        contact: expect.objectContaining({
          label: "Clara Prescott",
          email: "prescott@hollin.jp",
          phone: "+81 90 0000 0000",
          relationshipToUser: "Research collaborator",
          location: null,
        }),
      },
    });
  });

  it("clears removed card fields when saving an edited person", async () => {
    const core = makeCore();
    const { result } = renderHook(() => useContactWorkflow(core as never));

    act(() => {
      result.current.editContact(person);
    });
    act(() => {
      result.current.setContactForm((current) => ({
        ...current,
        phone: "",
        relationshipToUser: "",
      }));
    });
    await act(async () => {
      await result.current.createContact();
    });

    expect(core.persistWorkspaceMutation).toHaveBeenCalledWith({
      action: "apply",
      mutation: {
        kind: "update_contact",
        contactId: "person-1",
        patch: expect.objectContaining({
          phone: null,
          relationshipToUser: null,
        }),
      },
    });
  });

  it("closes the editor and resets the form without saving", () => {
    const core = makeCore();
    const { result } = renderHook(() => useContactWorkflow(core as never));

    act(() => {
      result.current.editContact(person);
    });
    expect(result.current.editingContactId).toBe("person-1");

    act(() => {
      result.current.cancelContactEdit();
    });

    expect(result.current.editingContactId).toBeUndefined();
    expect(result.current.contactForm).toEqual(emptyContactForm);
    expect(core.persistWorkspaceMutation).not.toHaveBeenCalled();
  });
});
