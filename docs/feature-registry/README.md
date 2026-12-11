# Feature registry and Help

[features.json](features.json) records Albarque workflows and supplies the topic list for Settings → Help. Each active ID maps to a title and instructions under `featureHelp.topics` in the English, Japanese and Simplified Chinese message catalogs. The first entries cover mailbox setup, saved replies, model setup, usage and desktop storage. Other existing workflows still need review.

## Maintaining a feature

1. Find the user outcome and review its entry point, implementation and relevant test. For a new outcome, add a stable kebab-case ID, an active status, its build availability (`all`, `local` or `hosted`), route, source and test paths. Record what the current Albarque source supports. Track release or installer verification separately.
2. Write the steps and expected outcome in all supported locales. Check prerequisites, changed defaults, access restrictions and failure states. Review related contextual hints and interactive tour steps if the same workflow appears there. For an internal capability without a Help topic, explain the user-impact decision in the change report.
3. Preserve IDs across renames. On removal keep the ID, set its status to `retired` and add a `reason` describing the removal or replacement. Remove its live guide translations. Retired entries are hidden in Help.
4. Run `npm run check:feature-registry` and the tests for the changed behavior. Include the affected IDs and actual checks in the commit or PR description, or give a concrete reason the change leaves the registry and guides accurate. The structural check verifies links and locale coverage. Reviewers verify that the instructions match the behavior.
