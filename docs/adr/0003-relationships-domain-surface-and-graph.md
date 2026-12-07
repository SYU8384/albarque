# ADR-0003: Relationships domain surface and graph view

- Status: Accepted
- Date: 2026-08-30
- Deciders: Albarque maintainer
- Scope: Relationship proposal surface routing, relationship card detail, and relationship graph visualization

## Context

The current `/proposals` decision surface centralizes Relationship, Affiliation, Opportunity, Project, Task, Calendar Item, Note, and Knowledge decisions behind one kind-tab board. That made sense while every category was a thin slice of one unified review queue. In practice the Relationships category is unlike the others in two ways:

1. **Approved Relationships are themselves the artifact.** Tasks become a checkbox; Projects become a planning screen. Relationships become a long-lived card the user reopens to recall what kind of interaction they have had with that person or organization. The decision is therefore tightly coupled to the artifact, and forcing the user to leave the artifact to clear the decision breaks the loop.
2. **Relationship proposals have an existing destination.** `/relationships` already exists as the list of saved people and organizations. Showing relationship proposals anywhere else splits the user's mental model between "the queue" and "the actual thing I care about".

The 2026-08-08 plan deferred the affiliation-only node/edge relationship map as Phase 2 after the underlying data proved useful; that data is now in production with `workspace_relationship_affiliations` and `workspace_contact_identities`. The graph view is therefore realizable.

The Relationships page also lacks detail context: opening a card does not show a derived interaction summary (which emails, opportunities, and projects touch this contact), the user's organization membership is read through a separate form, and there is no graph of who is connected to whom.

The `/proposals` board still has real value for cross-domain queue clearance and remains in place.

## Decision

### 1. Embed Relationship proposals in `/relationships`

`/relationships` gains a **Proposed** section above the existing saved-cards list. New-entity Relationship proposals (`create_contact`) render as proposal cards with inline edit-then-approve, Approve, Reject, Suppress similar, and Merge / Keep separate controls. Approve applies the mutation through the existing `om_apply_workspace_transaction` RPC; the new card appears in the saved list immediately and the proposal disappears from the Proposed section.

### 2. Show update-type proposals as badges on the saved card

`update_contact` and `create_affiliation` proposals do not float in the Proposed section. They appear as expandable **suggested updates** on the saved card they target. Approving one updates that specific card; rejecting it closes the proposal.

### 3. Dedicated card detail route at `/relationships/[id]`

A card opens a full route, not a modal, so the graph view, the Proposals overview, and future deep-links have a stable target. The detail route renders:

- Header: entity name, role/title, importance, frame color, custom color override.
- Interaction summary: derived at read-time from `workspace_object_source_refs` (linked emails), `last_interaction_at`, and linked Opportunities/Projects/Tasks/Calendar Items.
- Affiliations: for a person, the organizations they belong to and the primary current organization; for an organization, the people belonging to it (bidirectional — both directions are surfaced on the relevant detail page).
- Related contacts: people connected through shared email conversations (`≥ 2` shared conversations, edge labeled with the count). Toggle to hide derived edges.

### 4. Frame color by entity type, custom per-card override

A `workspace_contacts.color` column (`text`, nullable) carries a free per-card color override; when null, the frame color derives from `entity_type` (person → `--green`, organization → `--blue`; tokens already defined in `globals.css`). The picker uses the existing token palette and is intentionally not a named grouping system.

### 5. Read-only graph view as a `List | Graph` tab on `/relationships`

Nodes are people and organizations. Edges are affiliation edges (person↔organization) and derived shared-source edges (person↔person with `≥ 2` shared email conversations, labeled with the conversation count). The graph uses `@xyflow/react`; nodes use the same card chrome as the list view so color and entity-type cues stay consistent. The graph is read-only in this iteration (pan, zoom, click-through to `/relationships/[id]`).

### 6. Proposals overview stays, deep-links into `/relationships`

`/proposals` retains the cross-domain decision surface. The Relationships kind tab gains a `View in Relationships` action that deep-links to `/relationships#proposed`. The opposite direction: opening a saved Relationships card with pending update-badges surfaces a `View in Proposals` link only when the user prefers the queue surface (default off).

## Consequences

- `/relationships` becomes both the proposal surface and the artifact surface for Relationships. The unified `/proposals` overview remains the canonical place to clear a cross-domain queue at a glance.
- The Phase 2 relationship map deferred by D-025 is realized for people and organizations. Project/Opportunity/Task nodes are deliberately deferred — the relationship graph is the user's "who do I know" lens, not a workspace-wide object graph.
- A per-card color column is added; named groupings (e.g. "Investors = purple") are deferred and can be layered on top without migration.
- Inline edit-then-approve replaces the prior "request revision via Manager" round-trip for the most common proposal type. The `update_item` PATCH action already supports payload revision; the new UI surfaces it without changing the contract.
- The graph view adds a dependency (`@xyflow/react`) that does not exist in the repo today. It is interactive but read-only — gesture editing (drag-to-propose-affiliation) is deferred.

## Alternatives considered

### Keep Relationship proposals only in /proposals

Rejected. It separates the proposal from the artifact and forces a context switch for the category that most needs to keep its decision next to its evidence.

### Make /relationships fully proposal-free and let /proposals own Relationships entirely

Rejected. Same reason; the list of saved Relationships without its proposals is incomplete as a daily artifact surface.

### Build the relationship graph from a separate person↔person edge table managed by Manager proposals

Rejected for v1. The shared-source derived edges and affiliation edges already capture the durable and inferred connection signal; a third "Manager knows they know each other" proposal type is a modeling commitment that the user has not asked for and that adds Proposal surface area without proven need.

### Use d3-force or cytoscape for physics-based Obsidian-style graph

Rejected. `@xyflow/react` covers the navigation/lens use case with a smaller bundle and React-native ergonomics. Live physics-driven layout can be added later as a layout option if the user wants Obsidian-style drag.

### Color cards via named grouping system in v1

Rejected. A nullable free-pick color column is the minimal new persistence surface; named groups can layer on later without migration.