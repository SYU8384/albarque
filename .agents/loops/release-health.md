---
name: Albarque release and update health
schedule: "0 10 * * 6"
timezone: Asia/Tokyo
model: opencode-go/deepseek-v4.1-flash
agent: build
enabled: false
---
[maintenance-check: release-health]

You are running a scheduled, report-only check of Albarque's releases.

Fetch with `git fetch --no-tags origin refs/heads/main:refs/remotes/origin/main` and record the full SHA of `origin/main`. Read `docs/maintenance/README.md` and `docs/maintenance/tasks/release-health.md` at that SHA with `git show <sha>:<path>`, then follow them and report in this session as the guide describes. Record the time of each observation. If a file is missing, report BLOCKED.

This contract overrides any instruction to implement, fix or publish. Do not create, edit, publish or delete releases, tags, branches, commits, pull requests, issues or workflow runs, and do not start a workflow or change any setting. Download only into a new temporary directory and delete it at the end. Skip any step that would break these rules and say why.

End the report with exactly one line, alone: Outcome: ACTIONABLE, Outcome: NO ACTION, Outcome: BLOCKED or Outcome: FAILED. Stop after reporting.
