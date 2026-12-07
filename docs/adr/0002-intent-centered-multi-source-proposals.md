# ADR-0002: Proposals are durable changes supported by multiple sources

- Status: Accepted
- Date: 2026-08-11
- Deciders: Albarque maintainer
- Scope: Proposal extraction, matching, review, approval, and source provenance

## Context

The first unified Proposal queue still treated an email conversation or Manager response as the owner of a review packet. Section view projected each packet into mutation-specific cards, but repeated the same intended Project, Task, or Relationship whenever multiple messages proposed it. Source and Sender grouping therefore changed layout without integrating the durable change.

The review unit must preserve provenance and dependency safety without making users adjudicate the same intended workspace object once per email.

## Decision

A Proposal represents exactly one unresolved durable workspace mutation or one Knowledge decision. `workspace_proposal_batches` remains the approval record, but canonical rows use `primary_item_kind`, `topic_key`, and `canonical_identity_key` and may own only one pending mutation.

Email messages, provider conversations, Manager turns, notes, manual actions, and system observations are generalized Proposal Sources. Sources carry field-level evidence and may support more than one Proposal. Approval creates workspace-object source references for every cited email.

New candidates merge automatically only when kind and a strong identity agree: an existing object ID, verified external ID, exact normalized alias, or—in a Task—the parent identity plus action. Similar titles and semantic judgments create a Possible duplicate decision; the user explicitly chooses Merge or Keep separate. A Keep separate decision is durable.

User-edited fields are locked. Later evidence increments the Proposal revision and may update unlocked fields, but it cannot overwrite the edited draft. Conflicting evidence remains visible.

The product exposes two views:

- Section groups canonical Proposals by durable-change kind.
- Email conversations shows one provider conversation and the integrated Proposals it supports; Sender is a filter.

Canonical URL state is `view=section|email` with optional `sender`, `proposal`, and `source`. Legacy `group=section|email|sender` links are translated on load.

Dependencies are Proposal-to-Proposal links. Approval receives Proposal IDs and selected mutation IDs and atomically applies explicitly accepted required Proposals. Legacy packets are retained as superseded audit records with tenant-scoped lineage.

## Consequences

- The unresolved queue total counts durable changes, not source packets.
- A Project discussed by GitHub, Vercel, Railway, and Manager can be reviewed once with all citations.
- One conversation can support several Proposals, and one Proposal can appear from several conversations.
- Strong deterministic identities reduce duplicate review while Possible duplicate decisions prevent unsafe semantic collapse.
- Source, evidence, dependency, match, revision, and lineage records add storage and review complexity.
- `ProposalBundle`, `ReviewPacket`, and packet-shaped API keys remain compatibility terms only; new code uses canonical Proposal types and response keys.
- Initial reclustering is additive, idempotent, tenant-scoped, dry-runnable, and rollback-capable while canonical rows remain unresolved and unchanged.

## Alternatives considered

### Keep source packets and improve Section cards

Rejected because the same durable change remains independently approvable and repeated across messages.

### Merge every semantically similar title

Rejected because broad topic similarity is not durable-change identity and can collapse unrelated Tasks or Projects.

### Make conversations the canonical approval unit

Rejected because one conversation commonly proposes several changes and one change commonly accumulates evidence across conversations.

### Keep Sender grouping

Rejected because sender is useful filtering metadata but has no safe relationship to Proposal identity.
