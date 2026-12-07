# ADR-0001: Separate triage evidence from organization policy

- Status: Accepted
- Date: 2026-08-09
- Deciders: Albarque maintainer
- Scope: Email triage learning and organization-wide routing

## Context

The previous global-pattern surface mixed passive correction discovery, proposal generation, approval, and recent-mail application in one technical form. The same concept also appeared in Feedbacks, so administrators could not tell whether a row was evidence, a draft, or active policy. Passive behavior could be converted into proposals by a deterministic generator, while legacy rules could target destructive dispositions or unauthenticated domains.

Organization-wide routing has a wider blast radius than a personal rule. It therefore needs a visible evidence-to-policy boundary, explicit tenant scope, safe effects, complete preview, conflict handling, and revision history.

## Decision

Albarque separates the capability into Feedbacks -> Triage learning and Triage & routing -> Organization rules.

Triage learning exposes two redacted evidence sources. Reported feedback is eligible at three distinct users in 90 days and analysis may create only an inactive proposal. Observed correction signals appear only at three distinct users and five events in 90 days; they never create a proposal without an administrator starting and completing a draft.

Organization rules share the personal-rule AND/OR condition model but allow only verified sender, authenticated domain, mailing list, subject, and message conditions. They can route within Inbox, assign priority, or do both. A priority-only effect preserves the stored route during recent-mail application and allows ordinary classification and conversation routing to continue on new mail. User locks and personal rules always take precedence.

Activation requires a successful complete 30-day preview for the exact definition fingerprint. Preview and recent-application requests start durable after-response jobs and expose running/completed state rather than holding an admin HTTP request open. Zero matches warns but does not block. Divergent overlaps block activation. If a previously unseen divergent overlap matches future mail, no organization effect is applied and all involved rules are flagged for review.

Edits to active rules create replacement versions. The old version remains active until the replacement is previewed and atomically approved. Recent application is separately previewed, confirmed, idempotent, and revalidates message state and user protection before each write. Corrections flag rules for review at tiered distinct-user thresholds and never auto-disable policy.

Legacy records retain stable IDs and audit references. Safe active rules remain active with a preview recommendation; inactive rules need preview. Destructive and unauthenticated-domain rules are disabled for review.

## Consequences

- Evidence, drafts, and active policy have distinct product and persistence states.
- Administrators get a safer, more explainable review flow and provenance trail.
- Organization evaluation must consider every matching rule instead of picking by update time.
- Preview and recent-application records increase storage and worker complexity but provide auditable, resumable operations.
- The old passive proposal generator and global-pattern endpoints can be retired after callers move.
- Current alpha deployments use an explicit stable organization-scope key, defaulting to the installation's single organization. Every rule query and replacement is constrained to that key; future membership-aware tenancy can supply distinct scope keys without changing policy semantics.
- Future and recent organization-rule applications use one database transaction to revalidate user protection, write the routed state and provenance, append the triage audit event, and increment match health.

## Alternatives considered

### Keep one global-pattern form

Rejected because it keeps discovery, evidence, policy, and application ambiguous and exposes unsafe technical fields.

### Automatically promote high-frequency behavior

Rejected because frequency is not consent and repeated behavior by one user can distort policy.

### Choose the newest matching rule on conflict

Rejected because update time is not a policy priority and would make outcomes arbitrary.
