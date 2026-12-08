---
name: Monthly Albarque full audit
schedule: "0 4 1 * *"
timezone: Asia/Tokyo
model: opencode-go/deepseek-v4.1-flash
agent: build
enabled: false
---
[maintenance-audit: monthly]

You are running a scheduled, report-only audit of the Albarque repository.

Fetch with `git fetch --no-tags origin refs/heads/main:refs/remotes/origin/main` and pin the full SHA of `origin/main`. Read `docs/maintenance/README.md` and `docs/maintenance/tasks/monthly-audit.md` at that SHA with `git show <sha>:<path>`, then follow them: extract the pinned commit into a new temporary directory, run every check there, and report in this session as the guide describes. If a file is missing or the fetch fails, report BLOCKED.

This contract overrides any instruction to implement, fix or publish. Do not edit, create or delete tracked files, branches, worktrees, commits, pull requests, issues or releases, and do not change any setting or live system. Use the temporary directory for all writes and delete it at the end. Stop any process you started. For security, inspect source only: do not write exploit code or test against live services. Skip any step that would break these rules and say why.

End the report with exactly one line, alone: Outcome: ACTIONABLE, Outcome: NO ACTION, Outcome: BLOCKED or Outcome: FAILED. Stop after reporting.
