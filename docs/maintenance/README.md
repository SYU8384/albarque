# Scheduled maintenance

OpenChamber runs Albarque's maintenance jobs. Each job is a loop file in `.agents/loops/`: its front matter holds the schedule, model and agent, and its body is the prompt. The prompt points at a task file in `docs/maintenance/tasks/`, which holds the scope. A loop in the repository starts disabled, and OpenChamber asks for approval before it runs a new or changed loop, so editing a loop here changes nothing until someone approves it there.

| Loop | Schedule (Asia/Tokyo) | Task |
| --- | --- | --- |
| `weekly-audit.md` | Mondays 04:00 | [Weekly change audit](tasks/weekly-audit.md) |
| `monthly-audit.md` | 1st of the month, 04:00 | [Monthly full audit](tasks/monthly-audit.md) |
| `release-health.md` | Saturdays 10:00 | [Release and update health](tasks/release-health.md) |

## How a job runs

Every job is report-only. It reads, runs checks and reports; it never changes the repository, a release or a setting.

A repository audit works on a pinned copy of `main`, never on the registered checkout:

1. Run `git fetch --no-tags origin refs/heads/main:refs/remotes/origin/main` in the registered checkout and record the full SHA of `origin/main`. Fetching is the only thing the job does to that checkout.
2. Extract that commit into a new temporary directory with `git archive <sha> | tar -x -C <dir>`, and run `npm ci` there. Do every check in that directory.
3. Delete the directory when the report is written, and stop any process the job started.

If the fetch, the extraction or `npm ci` fails, report BLOCKED with the command and its output, and do only read-only diagnostics.

An operational check (release health) reads live state with `gh` and anonymous HTTP requests from the registered checkout. It records the time of each observation.

## What a job must not do

- Edit, create or delete tracked files, branches, tags, worktrees, commits, pull requests, issues, releases or workflow runs.
- Change repository, Actions or release settings, or start a workflow.
- Use credentials other than the `gh` login already present, or send repository content to any service other than GitHub.
- Write outside its temporary directory.

When a check would need any of these, skip it and say why in the report.

## The report

Post the report in the job's session. It holds:

- the task file it followed and the SHA that task file was read at;
- the pinned SHA, and the comparison base for a change audit;
- what was examined and what was skipped, with the reason for each skip;
- for each finding: the evidence (file and line, command and output), how to reproduce it, how confident the job is, and the correction or next check it proposes.

Keep enough evidence in the report to reproduce each finding after the temporary directory is gone. End with exactly one line, alone:

- `Outcome: ACTIONABLE` when at least one finding is verified and needs follow-up;
- `Outcome: NO ACTION` when the audit finished and found nothing to follow up;
- `Outcome: BLOCKED` when a prerequisite failed;
- `Outcome: FAILED` when the job itself could not finish.

A maintainer reads the report and decides what to fix. Fixes are made on their own branch, outside the job.
