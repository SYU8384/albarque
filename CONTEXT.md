# Albarque Context

Albarque is a private manager workspace for life, personal commitments, email and independent work. This glossary defines the product language used across planning, UI copy, docs, and code discussions.

## Language

### Actors And Workspace

**User**:
The authenticated account that owns a private Workspace.
_Avoid_: Creator when referring specifically to login, authentication, or tenancy.

**Creator**:
The person or business context the Manager helps. In the current product this is usually the same person as the User, but the terms stay separate for future studio or team use.
_Avoid_: User when referring to audience, offers, goals, relationships, or business context.

**Manager**:
The user-facing product role that helps the Creator manage work, memory, email, and decisions. In product copy the Manager is always called **Alba** (after the albatross in the Albarque logo). Alba is one fixed character: users can adjust its tone and standing instructions but not its name. Code identifiers and AGENTS.md section names keep "manager".
_Avoid_: Agent in product copy; "Manager" or "your manager" in user-facing copy (say Alba).

**Agent**:
The technical/runtime actor that generates replies, proposals, and memory writes for the Manager experience.
_Avoid_: Manager when discussing runtime execution, prompts, APIs, or orchestration.

**Workspace**:
The whole private operating context owned by a User: settings, notes, sessions, chat, objects, approval requests, email state, and memory.
_Avoid_: Using Workspace to mean only the center tab surface or only an OpenClaw runtime workspace.

### Work And Objects

**Workspace Object**:
A structured durable record inside a Workspace. The user-facing managed object types include Relationship, Opportunity, Project, Task, Calendar Event, and Note. Knowledge records remain Notes and Memory with separate trust-state semantics.
_Avoid_: Memory Note, Canonical Note.

**Relationship**:
A durable person or organization context that is worth remembering for future communication, follow-up, opportunities, projects, tasks, or source history. Do not create one for every sender.
_Avoid_: Contact in product copy, audience segment.

**Contact**:
The compatibility database/API name for a Relationship while `workspace_contacts` remains the persistence table.
_Avoid_: Using Contact as the primary product term in new UI or docs.

**Affiliation**:
A time-aware role linking a person Relationship to an organization Relationship, with title, department, current/former state, and an optional primary relationship. It is not a duplicate person or organization card.
_Avoid_: Encoding a title only in free-form relationship notes when a durable organization link is known.

**Opportunity**:
An external outcome with a counterpart or win/loss-style state, such as a booking, sale, partnership, or lead.
_Avoid_: Project, generic growth idea.

**Project**:
Committed multi-step work to deliver an accepted opportunity, campaign, launch, client outcome, workshop, content series, or other execution goal. Projects coordinate milestones, tasks, dates, blockers, and source history.
_Avoid_: Opportunity when there is no external counterpart or outcome to win or lose.

**Plan**:
The compatibility database/API name for a Project while `workspace_plans` remains the persistence table.
_Avoid_: Using Plan as the primary product term in new UI or docs.

**Task**:
An internal execution record linked to a Project next action. Standalone Tasks are not a user-facing feature and must not be proposed as new workspace objects; use Project next actions instead.
_Avoid_: Session Item, standalone Task lists.

**Calendar Item**:
A stored explicit scheduled event such as a call, launch, live appearance, travel/event booking, or non-task reminder. Task due dates, Opportunity decision dates, Project target dates, and Project milestone dates are projected into Calendar without duplicate stored Calendar Items.
_Avoid_: Task when the thing is an event or deadline itself.

**Today**:
A cross-domain presentation of Calendar Items, Project handoffs and dates, Inbox conversations needing action, Proposals awaiting review, and Updates that currently deserve attention. Today is not a new Workspace Object or a parallel work queue; each item retains its canonical owner and workflow.
_Avoid_: Duplicating source records, generating commitments merely because Today opened, or replacing Updates and Manager chat.

**Today projection**:
The read-only derivation of what Today currently shows: its items, their counts, and which of them the User has not yet seen. It is recomputed from the canonical owners and is never stored; pinning, completing or dismissing an item is the User's own Today state, not part of the projection.
_Avoid_: Today queue, Today feed, or treating the projection as a record that can be edited.

### Notes, Memory, And Sessions

**Note**:
A Markdown record in the Workspace. Notes can hold canonical guidance, working memory, object-linked context, or user-written information.
_Avoid_: Workspace Object.

**Canonical Note**:
A special Note with a stable name and loading role. `AGENTS.md` is the single user-facing canonical manager note; older root notes such as `IDENTITY.md`, `SOUL.md`, `USER.md`, `TOOLS.md`, and `MEMORY.md` are legacy migration inputs or archived backups, not active canonical notes.
_Avoid_: Canonical File except when discussing export to a file-shaped runtime workspace.

**Memory Note**:
A Note that stores working or trusted memory about preferences, rules, relationship context, or business context. A Memory Note is not a Workspace Object.
_Avoid_: Workspace Object.

**Object-Linked Memory**:
A Memory Note tied to a stable object: Relationship, Opportunity, or Project. Tasks and Calendar Items inherit memory context through their primary link instead of owning long-term memory directly.
_Avoid_: Attaching long-term memory directly to every Task or Calendar Item.

**Session**:
A Manager work stream such as a daily briefing, live email summary, or memory review. Auth sessions, chat sessions, and runtime sessions must be qualified.
_Avoid_: Using Session unqualified for authentication, chat, or OpenClaw runtime state.

**Session Item**:
An observation or suggested action inside a Session. A Session Item can lead to a Task or Approval Request, but is not itself a Task.
_Avoid_: Task.

### Decisions

**Chat Action Authority**:
The pre-inference evaluation of an authenticated user message in Manager chat that determines what mutations or actions the Manager is authorized to execute directly rather than routing to Proposals. An explicit calendar instruction or timing follow-up confers calendar authority; all unrequested or non-calendar mutations remain Proposals.
_Avoid_: Execution Token, Client Authority.

**Triage Decision**:
A canonical resolved evaluation of an inbound email message covering Mail status, disposition, priority, Custom category matches, summary, suggested action, and provenance evidence. Every classification branch settles into this single representation before database persistence and Proposal extraction.
_Avoid_: Intermediate Classification, Pipeline Patch.

**Triage Decision vocabulary**:
The canonical dispositions, queues, priorities and flags a message may settle into, together with the correspondence between Mail status and disposition or queue. The Triage Decision settles into this vocabulary before persistence. Priority is a separate axis and never selects a Mail status.
_Avoid_: Intermediate Classification, Pipeline Patch.

**Manager Priority**:
A selected onboarding focus such as booking clients, improving Inbox or managing partnerships. Stored `CreatorGoal` values and compatibility types remain unchanged.
_Avoid_: Goal in new product/domain copy for this onboarding concept.

**Proposal**:
One source-supported durable workspace change or Knowledge decision waiting for the User to approve, reject, edit, or request revision. A Proposal may cite any number of email conversations, Manager turns, notes, manual actions, or system observations. Sources are evidence and never Proposal identity.
_Avoid_: Pending mutation, source packet, or Proposal Bundle in product language.

**Proposal Source**:
Evidence supporting a Proposal. Email conversations, individual email messages, Manager turns, notes, manual actions, and system observations may all contribute sources and field-level citations to the same Proposal.
_Avoid_: Treating the sender, message, or conversation as the Proposal owner.

**Email Conversation View**:
A source-oriented projection that shows each provider conversation once and links to the integrated Proposals it supports. Sender is a filter inside this view, not a grouping or identity rule.
_Avoid_: Source / conversation, Sender grouping.

**Approval Request**:
Compatibility name for a Proposal in older APIs and persistence code.
_Avoid_: Approval Request in new product navigation or UI copy.

**Approval**:
The User decision that allows a Manager-proposed workspace write or external send to proceed. Direct User edits apply immediately and are not Approval Requests.
_Avoid_: Requiring approval for every User-created edit.

**Inbox**:
The email-only source surface for routed messages and reply drafts. It does not own a parallel Work queue; users can analyze an eligible message into Proposals. Flagged mail remains an Inbox state.
_Avoid_: General task list, all pending decisions.

**Updates**:
The Manager’s proactive feed of useful, source-supported developments, security notices, opportunities, and follow-up context. Users can inspect the evidence and ask about a specific update.
_Avoid_: For You, For you as the name of this product surface.

**Proposals**:
The unified decision surface for email-derived and Manager-derived Relationship, Affiliation, Opportunity, Project, Task, Calendar Item, Note, and approved-memory suggestions. Email draft decisions stay in Inbox.
_Avoid_: Inbox, Review, Approvals.

**Work**:
The compatible legacy execution surface for Tasks, Projects, Opportunities and Notes. Ordinary Work links lead to Projects and Calendar is independent directly below Inbox. Existing records and compatible URLs remain intact.

### Background Work

**Recurring task**:

A user-owned instruction and schedule in Manager. Its first capability checks a public web query and publishes new matches in Updates. Each run retains an outcome. Follow-up starts when the User selects a result and submits an instruction in Manager.
_Avoid_: Project Task, Scheduled briefing.

**Background drain**:
The scheduled claiming and completion of queued background work: mail sync, triage, chat recovery, memory maintenance, connected updates, routines, recurring tasks and scheduled sends. It proceeds whether or not the User has the product open. Work the User starts directly, such as sending a Manager chat message, is not part of it.
_Avoid_: Cron, scheduler, or unqualified worker.

### AI Requests

**Model call**:
One request to a model made for a User, together with its routing, retries, failure handling and cost accounting. Workflow code asks for a model call by naming the workflow and the messages; it never addresses a provider directly.
_Avoid_: Provider call or direct call for anything outside the model call module.

**AI readiness**:
Whether AI can run for a User and workflow right now, given as one reason: ready, not entitled, not connected, key rejected or cooling down. Setup, the AI banner, settings and Background drain admission all read the same reason.
_Avoid_: Saying AI is available when only a key has been saved.

**Stored cost**:
The price of a model call, fixed when its activity row is written, with its cost source: local, Luna, catalog, mixed, unpriced, or none for a call stopped before it reached a model, which cost nothing. The usage page and task spend both read it. A model on the User's own computer is free; a call nothing can price is unpriced, never free.
_Avoid_: Recomputing cost at read time from raw usage fields.

**Agent backend**:
The runtime that executes Agent work: native, which calls models directly, or OpenClaw, the legacy gateway. An unset selector means native.

### Compatibility Terms

**Sponsor, Brand, Campaign**:
Legacy terms retained for compatibility with older data and partnership use cases. New general product language should prefer Relationship, Opportunity, Partnership, and Project.
_Avoid_: Using these as the default product framing.

## Flagged Ambiguities

- **Memory Note vs Workspace Object**: Memory Note is a Note. Workspace Object excludes memory.
- **Inbox vs Proposals**: Inbox is email-only. Proposals are the cross-domain decision surface.
- **Manager vs Agent**: Manager is product language (shown to users as Alba). Agent is technical/runtime language.
- **User vs Creator**: User owns the account and Workspace. Creator is the managed business/person context.

## Mail Triage

**Mail status**:
Where a message stands in triage: Needs action, For review, Waiting, FYI, Archived, Spam, or Trash. Mail status and triage priority are independent axes, and priority never selects a Mail status.

**Trash disposition**:
A lifecycle placement only the User, their Personal rules, or provider placement may set. The Agent and the system never set it; Triage settlement turns an attempted Trash from either into Archived and records why.
_Avoid_: Automatic Trash, Agent Trash.

**Triage settlement**:
The one step that turns a message and a classification candidate into its stored Triage Decision. User locks win over Personal rules, Personal rules over Organization rules, and Organization rules over classification. Mail status, priority, summary, evidence, rule counters and the audit event are written in one transaction. Arrival and reclassification both settle this way.
_Avoid_: Writing Mail status directly from a caller.

**Settlement actor**:
Who is placing a message: the User, a Personal rule, an Organization rule, the Agent, the fallback classifier (the deterministic placement used when the Agent does not run or fails), provider placement or the system. The Trash disposition rule is checked against it.

**First placement**:
The Mail status stored when a message is inserted, before settlement has run. Arrival settles the message straight afterwards; if that fails, the Background drain applies the rules later.

**Inbox query**:
The view, filters and sort that decide which messages an Inbox shows. It is parsed, validated and serialised in one place, and "select all matching" acts on exactly the Inbox query the list shows.

**Outbound sender**:
The transport that sends one claimed draft: a mailbox account, independent SMTP, the legacy Gmail connector, legacy SMTP or Resend. Sender resolution picks exactly one for each send attempt.

**Send attempt outcome**:
Sent, not sent, or unknown. Not sent means the provider certainly did not send the message, so the draft can be sent again. Unknown means it may have been sent, so the attempt stays unresolved until mail sync or the User confirms it.

**Custom category**:
A user-defined grouping applied to individual emails. Category assignment leaves mail status and triage priority alone. Gmail's provider categories are separate mailbox metadata. Personal routing rules can explicitly set mail status or priority.

**Workflow**:
A process with multiple steps, such as drafting a reply, requesting approval, and sending it.

## Category Interpretation Lifecycle

A customized email category may keep one confirmed matching policy active while a newer interpretation is compiled and previewed. Definition edits, clarification answers, and retries replace only the expected pending version; they never clear the confirmed-policy pointer. Activation is the explicit confirmation boundary. Archiving cancels pending interpretation work and disables attached rules while retaining the confirmed policy for restoration; permanent draft deletion removes the category atomically. OpenClaw remains the sole external interpretation runtime.

## Smart Matching and Inbox State Boundaries

Smart email matching has one server-owned orchestration boundary. It owns entitlement gating, evaluation-cache lookup and persistence, AI-first allowance reservation/settlement, and the sole OpenClaw adapter invocation; the policy engine remains the pure compilation and evaluation mechanism. Inbox clients share one normalized query identity for route parsing, cache keys, request serialization, and all-matching selection. Pure Inbox projection transitions own pagination deduplication and stale-response acceptance so route surfaces do not redefine those semantics.

## Example Dialogue

Dev: "Should this client lead be a Project?"

Domain expert: "No. Because there is an external counterpart and a win/loss outcome, it is an Opportunity linked to a Relationship."

Dev: "The manager suggested saving a new preference about that client. Is that a Workspace Object?"

Domain expert: "No. It is a Memory Note. If it is tied to the client, make it Object-Linked Memory for the Relationship."

Dev: "The manager suggested creating a follow-up task. Where does the user decide?"

Domain expert: "That is an Approval Request in Approvals. If the user wants it changed, they use Revise so the Manager proposes a replacement."


## Triage Learning and Policy

**Correction signal**:
A passive observation that a user changed a mail status or priority after triage. It is evidence for learning, never policy and never an automatic proposal.
_Avoid_: Treating one user's repeated actions as cross-user support.

**User feedback**:
An explicit redacted correction submitted through Improve future triage. Organization analysis requires feedback from at least three distinct users within 90 days.
_Avoid_: Assuming explicit feedback automatically authorizes an organization-wide rule.

**Learning candidate**:
A privacy-thresholded, redacted pattern in Feedbacks -> Triage learning. A candidate can come from User feedback or Correction signals and is still evidence, not policy.
_Avoid_: Calling a candidate a rule.

**Organization rule proposal**:
An inactive, reviewable draft with intent, normalized AND/OR conditions, a safe Inbox effect, evidence provenance, and a definition fingerprint. It cannot affect mail until an administrator completes a matching preview and activates it.
_Avoid_: Proposal when referring to an active policy.

**Organization rule**:
An administrator-approved rule scoped to the current organization. It can route only to Suggestions, Important, Waiting, or FYI. It can assign priority with or without a route and applies only after user locks and Personal rules. It cannot archive mail or route to Done, Spam, or Trash.
_Avoid_: Global rule or universal rule, because the policy never crosses tenant boundaries.

**Personal rule**:
A user-authored rule scoped to that user's mail. Personal rules and user locks take precedence over every Organization rule.
_Avoid_: Organization rule for a user-specific preference.

Evidence and policy are separate lifecycle states. Reported feedback analysis may create only an inactive Organization rule proposal. Observed patterns never create proposals until an administrator explicitly starts and completes a draft. Every activation requires a successful, durable asynchronous 30-day preview for the exact definition fingerprint. Divergent overlaps block activation; an unseen future conflict applies no organization effect and flags all matching rules for review. Corrections may flag an active rule for review but never disable it automatically. Each rule carries an explicit deployment organization scope; match application, audit-event creation, and match-counter updates occur atomically, and the health strip reads 30-day match and correction events rather than lifetime estimates.

## Legacy work retirement

Independent Calendar owns scheduled time. Legacy Work presentation destinations are retired, including the `legacy=1` escape hatch. Project, Opportunity and Task remain durable domain records with existing APIs and associations. User-written task notes are private Notes linked to a Task, accessible through Knowledge; they are not long-term object-linked Memory.



## Owned execution transition (2026-10-25)

The owner approved Albarque-owned conversations, tasks, approvals and memory with direct bounded model/tool execution and optional OpenCode 2 background sessions. An unset Agent backend selector means native execution; `ALBARQUE_AGENT_RUNTIME=openclaw` keeps the legacy backend. This supersedes earlier OpenClaw-only statements as the architectural target; those statements describe the legacy backend until cutover.
