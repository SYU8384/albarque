# Weekly change audit

Audit what landed on `main` in the last seven days. Follow [scheduled maintenance](../README.md) for the pinned copy, the limits and the report.

## Scope

1. Pin `origin/main` as the target. Take as the base the last commit on `origin/main` older than seven days before the target's commit time (`git rev-list -1 --before=<time> origin/main`). Record both SHAs and `git log --oneline <base>..<target>`. If there are no commits in the range, report `Outcome: NO ACTION` after the checks in step 3.
2. Read `CONTRIBUTING.md`, `CONTEXT.md` and `docs/adr/` at the target. Then review `git diff <base> <target>` for:
   - **Glossary drift.** A domain term the diff introduces, renames or uses differently from its `CONTEXT.md` entry, or a term the entry lists under _Avoid_. Name the term, the entry and the hunk.
   - **ADR conflicts.** A change that contradicts an accepted ADR, for example Organization-rule effects written outside the one transaction ADR-0001 requires.
   - **Shipped migrations.** Any change to a file in `db/migrations/` that existed at the base. A shipped migration may already have run on someone's machine, so a change belongs in a new migration. Also check that a new migration is counted in `src/lib/server/local-db/baseline.integration.test.ts` and `local-user.integration.test.ts`.
   - **Text the app shows.** New text that reaches the screen but is written in a component or sent by the server instead of living in `messages/`, and any `messages/en.json` key missing from `messages/ja.json` or `messages/zh-CN.json`.
   - **Behaviour without tests.** A changed behaviour (not a rename or a refactor) with no test in the range that would fail without it.
3. In the pinned copy, run and record the result of each:
   - `npx next typegen && npx tsc --noEmit`
   - `npm run lint`
   - `npx vitest run`
   - `npm audit --omit=dev --audit-level=high`

A check that fails here and passes in CI on the same SHA is a finding about the environment: report both results.

Do not review style, naming outside the glossary, or code the range did not touch. The monthly audit covers the whole codebase.
