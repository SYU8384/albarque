# Security scanning and dependency updates

Five free tools check the repository. None of them is a required check yet: each one first records a baseline, and the owner decides when to start blocking on it (see [Turning on enforcement](#turning-on-enforcement)).

| Tool | Looks for | Runs on | Results | Blocks a pull request? |
| --- | --- | --- | --- | --- |
| Gitleaks | Secrets in Git history | Every pull request (its commits), pushes to `main` (the pushed commits), Mondays (whole history) | Job summary, redacted | Fails on a new finding; not required |
| Semgrep | Insecure code patterns | Every pull request (new findings only), pushes to `main`, Mondays | Pull request annotations; code scanning for `main` | Only once `SECURITY_ENFORCE` is on |
| CodeQL | Data-flow vulnerabilities in JS/TS and in the workflows | Every pull request, pushes to `main`, Wednesdays | Code scanning | Through code scanning's own rules, once configured |
| Trivy | Known-vulnerable dependencies, IaC misconfigurations | Pull requests and pushes that change a manifest or IaC file, daily | Job summary; code scanning for `main` | Only once `SECURITY_ENFORCE` is on |
| Dependabot | Outdated and vulnerable dependencies | Mondays 06:00 Tokyo; security updates as advisories appear | Pull requests and Dependabot alerts | Never merges anything |

`npm audit --audit-level=high` in `ci.yml` already gates every pull request on high-severity npm advisories. Trivy overlaps with it on purpose, but runs only when dependencies change and once a day, so the same lockfile isn't scanned twice on every push.

All workflows start with `permissions: {}` and give each job only what it needs. Checkouts don't keep the token (`persist-credentials: false`). Every workflow uses `pull_request`, never `pull_request_target`, so a pull request from a fork gets a read-only token and no secrets. The Semgrep and Trivy scan jobs have `contents: read` only. Each hands its SARIF file to a separate upload job ("Semgrep upload", "Trivy upload"), which is the only job with `security-events: write` and never runs for pull requests. CodeQL's analyze job needs `security-events: write` on every run, including pull requests, as GitHub designed it.

Third-party actions are pinned to full commit SHAs. The scanners run from Docker images pinned by digest: the official `semgrep/semgrep`, `aquasec/trivy` and `zricethezav/gitleaks` images. The `gitleaks-action` and `trivy-action` wrappers aren't used. Gitleaks' wrapper needs a licence key for organisation repositories, and pinning the CLI image directly removes one more third-party layer from each scan.

## Gitleaks

Files: [`.github/workflows/gitleaks.yml`](../../.github/workflows/gitleaks.yml), [`.gitleaksignore`](../../.gitleaksignore).

Gitleaks reads commits, not just the current files, so a secret that was committed and later deleted is still found. It runs with `--redact` and without `--verbose`, and the container has no network. The JSON report is deleted after the job summary is written; the summary shows rule, file, line, commit and fingerprint, never the value.

`.gitleaksignore` lists accepted false positives by fingerprint (`commit:file:rule:line`). A fingerprint covers one finding in one commit, so it can't hide the same string added somewhere else later. Every entry needs a comment saying why it is not a secret.

When the job fails:

1. If the value is a real credential, revoke or rotate it at the provider first. Removing it from the branch doesn't help once it has been pushed; it is in the history and may already be copied.
2. Then remove it from the code (and, if needed, from history, which needs a force-push and coordination).
3. If it is a false positive, add the fingerprint from the job summary to `.gitleaksignore` with a reason. Don't add path-wide or regex allowlists without a reviewer agreeing.

To scan locally: `docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:v8.30.1 git /repo --redact`.

## Semgrep

Files: [`.github/workflows/semgrep.yml`](../../.github/workflows/semgrep.yml), [`.semgrep/albarque.yml`](../../.semgrep/albarque.yml), [`.semgrepignore`](../../.semgrepignore).

The open-source CLI runs with no Semgrep account and metrics off. It uses these registry packs: `p/javascript`, `p/typescript`, `p/react`, `p/nextjs`, `p/owasp-top-ten`, `p/jwt`, `p/sql-injection`, `p/xss` and `p/github-actions`. `p/nodejsscan` was tried and left out: on this code base it produced about 200 findings, almost all regex-DoS warnings on ordinary regular expressions and "hard-coded secret" matches in tests, which Gitleaks already covers.

`.semgrep/albarque.yml` adds rules for this code base:

| Rule | Severity | Checks |
| --- | --- | --- |
| `albarque-api-route-without-route-auth` | info | An API route handler that isn't wrapped in `withRouteAuth` |
| `albarque-session-token-used-for-writes` | warning | `verifySessionToken` used in a POST/PUT/PATCH/DELETE handler |
| `albarque-sql-built-from-template` | warning | SQL text built with `${}` interpolation |
| `albarque-unsanitised-html` | info | `dangerouslySetInnerHTML` with a non-literal value |
| `albarque-tls-verification-disabled` | error | `rejectUnauthorized: false` or `NODE_TLS_REJECT_UNAUTHORIZED=0` outside tests |
| `albarque-electron-insecure-webpreferences` | error | Electron windows with isolation, sandbox or web security turned off |
| `albarque-electron-open-external-unchecked` | warning | `shell.openExternal` with any non-literal URL, until the call site is reviewed and marked `nosemgrep` |
| `albarque-weak-random-for-secret` | warning | `Math.random()` assigned to a token, key, nonce or similar |
| `albarque-weak-hash-for-secret` | info | MD5 or SHA-1 |
| `albarque-secret-logged` | warning | A password, token or key passed to `console.*` |
| `albarque-secret-in-response` | warning | A credential-named field in an API JSON response |

On a pull request Semgrep compares against the base commit (`--baseline-commit`) and reports only what the pull request adds, so the existing findings don't show up on every change. On `main` it scans everything and uploads the results to code scanning, where the baseline is tracked.

Semgrep sometimes can't check part of a file: the file doesn't parse, or a rule runs past the 30-second timeout. It says nothing about that by default, so an unscanned file would look clean. The job summary lists these files under "Not fully scanned". With `SECURITY_ENFORCE` on, a pull request fails if one of its changed files timed out or didn't parse at all, the same as one with a new error-level finding. A partial parse, where Semgrep skips a small piece (usually a shell snippet inside a workflow) and scans the rest, is listed but doesn't block: `ci.yml` and `release.yml` already do this. On `main` everything is only listed. Not every syntax error is reported: Semgrep recovers from some without saying so.

To accept a finding, add a `nosemgrep: <rule-id>` comment with a short reason, and have it reviewed like any other change. Write it in the file's own comment syntax: `// nosemgrep: <rule-id>` in JavaScript and TypeScript, `# nosemgrep: <rule-id>` in YAML and shell. Put it at the end of the line where the finding starts, or on the line above. In a workflow, a finding inside a `run:` script is better fixed than suppressed (move the `${{ }}` value into `env:`). If it must be suppressed, put `# nosemgrep: <rule-id>` on the line above `run:`, where the finding starts. Inside the script Semgrep won't see it, and a `//` comment appended to a command there is passed to the command as an argument. Don't widen `.semgrepignore` to hide findings; it is for generated and vendored files only. `src/lib/supabase/database.types.ts` is in it because it is generated and made several rules time out. `.semgrep/tests/` is in it because it holds deliberately bad examples.

`.semgrep/tests/albarque.js` shows what each custom rule must and must not report (`ruleid:` and `ok:` comments). The workflow runs `semgrep --test` on it before scanning, so a rule edit that breaks an example fails the job. When you change a rule, add an example for the case you changed.

To scan locally: `docker run --rm -v "$PWD:/src" semgrep/semgrep semgrep scan --metrics=off --config p/javascript --config .semgrep/` (add the other packs as needed).

## CodeQL

File: [`.github/workflows/codeql.yml`](../../.github/workflows/codeql.yml).

CodeQL is free because the repository is public. It analyses `javascript-typescript` and `actions` with no build step, using the `security-extended` query suite. This is "advanced setup"; GitHub's "default setup" must stay off, or the two will conflict. If the repository ever becomes private, CodeQL needs GitHub Code Security, which is paid; disable this workflow rather than enabling that without the owner's approval.

## Trivy

Files: [`.github/workflows/trivy.yml`](../../.github/workflows/trivy.yml), [`trivy.yaml`](../../trivy.yaml).

Trivy runs `trivy fs` with two scanners: `vuln` (the npm lockfile, including dev dependencies) and `misconfig` (Dockerfiles, Kubernetes, Terraform, CloudFormation, Helm, ARM). Its secret scanner is off because Gitleaks does that job. The repository has no Dockerfile, container image or infrastructure-as-code today (the website deploys through Cloudflare with `wrangler.jsonc`, which Trivy doesn't check), so the misconfiguration scanner currently finds nothing to scan. It is on so that a Dockerfile or Terraform file added later is checked without changing the workflow. If the project starts building a container image, add a `trivy image` step for it.

MEDIUM and above go to code scanning. HIGH and CRITICAL are printed in the job summary, and the gate counts only HIGH and CRITICAL issues that have a fixed version. The gate is the job's last step, after the results are handed to the upload job, so a failing gate on `main` still updates code scanning. The vulnerability database is cached for a day.

To accept a vulnerability that doesn't affect Albarque, add it to `.trivyignore.yaml` (`trivy.yaml` points Trivy at it, and Trivy stops if the file is missing) with a `statement` explaining why and an `expired_at` date, so the exception is reviewed again.

## Dependabot

File: [`.github/dependabot.yml`](../../.github/dependabot.yml).

Dependabot alerts and Dependabot security updates are switched on in the repository settings. Security updates open their own pull requests whenever an advisory has a fix; they aren't grouped or delayed.

Version updates run every Monday for npm (the root `package.json`) and GitHub Actions (workflows and the composite action in `.github/actions/setup`). Minor and patch updates come as one grouped pull request per ecosystem. Major updates are grouped too: one pull request for app packages, one for development tools, and one for GitHub Actions. At most 3 npm and 2 Actions update pull requests are open at a time. Every pull request runs the full CI including the Windows, macOS and Linux builds, and GitHub runs only 20 jobs (5 on macOS) at once for the repository, so a burst of single-package pull requests queued everyone's checks. When one major in a group breaks the build, take it out of the group with `@dependabot ignore <package> major version` on the pull request and upgrade it by hand in its own pull request. A new release has to be at least 7 days old (14 for majors) before Dependabot proposes it, which gives time for a compromised release to be pulled. Nothing is merged automatically.

What Dependabot doesn't update:

- `packages/minimatch-compat`, whose `minimatch` pin has to match the `overrides` in `package.json`. Update both together by hand.
- Entries in `overrides`. When Dependabot can't resolve an advisory because of an override, change the override by hand.
- The scanner images pinned by digest in the Semgrep, Gitleaks and Trivy workflows.

## Maintenance

Monthly, or when a scanner release fixes something you need:

- Bump the three scanner images. Pull the new tag, read its digest with `docker inspect --format '{{index .RepoDigests 0}}' <image>:<tag>`, and update both the digest and the version comment in the workflow.
- Read the new code scanning alerts on `main` and either fix them, open an issue, or dismiss them in the Security tab with a reason. A dismissal with a reason is the record; don't suppress in code without one.

When a new kind of file appears (a Dockerfile, a Python script, Terraform), check that it is covered: add a language to CodeQL's matrix, an ecosystem to `dependabot.yml`, or a path to Trivy's `paths` filter.

## Baseline (2026-12-11)

Recorded on `main` at `d21366d`, before any check was enforced.

- Gitleaks, whole history (153 commits): 14 findings, all false positives, all listed in `.gitleaksignore`. Twelve are fake keys and tokens in tests, one is the self-signed TLS key used by a localhost-only test server (`tests/fixtures/mailing-list-test-key.pem`), and one is a localStorage key name. No real secret was found.
- Trivy: 3 MEDIUM (`css-what` 6.2.2, fixed in 8.1.0), the same three advisories as the open Dependabot alerts. No HIGH or CRITICAL issues, and no misconfigurations.
- Dependabot: 3 open alerts (the `css-what` ones above) and 23 fixed.
- Semgrep: 86 findings: 4 error, 8 warning, 74 info.
  - Error: `gcm-no-tag-length` in `src/lib/server/secret-crypto.ts`, `src/lib/server/content-envelope-crypto.ts` and `scripts/dev-data.mjs`. AES-GCM decryption doesn't pin the authentication tag length, so a shortened tag would be accepted. Worth fixing by passing `{ authTagLength: 16 }` to `createDecipheriv`.
  - Error: `run-shell-injection` in `ci.yml` (`${{ github.base_ref }}` inside `run:`). The base branch name is chosen by people with write access, so the risk is low; moving it into an `env:` variable would clear it.
  - Warning: `shell.openExternal` called with an unchecked URL in `desktop/main.mjs` (3), `dangerouslySetInnerHTML` on mail HTML in `EmailConversationReader.tsx` (2), `rejectUnauthorized: false` in two integration tests that talk to a local test server, and `set local role ${who.role}` in the local PostgREST handler, where the role comes from a fixed set of three.
  - Info: 57 route handlers without `withRouteAuth` (among them cron jobs, sign-up and device enrolment, each of which needs checking for the check it relies on instead), 9 uses of `dangerouslySetInnerHTML`, 8 MD5/SHA-1 uses (in the code and tests) for content fingerprints.
- CodeQL: no analysis existed before this change; the first run on `main` sets its baseline.

## Turning on enforcement

When the baselines above have been triaged:

1. Set the repository variable `SECURITY_ENFORCE` to `true` (Settings > Secrets and variables > Actions > Variables). Semgrep then fails a pull request that adds an error-level finding or has a changed file it couldn't scan (a timeout or parse error), and Trivy fails on a fixable HIGH or CRITICAL vulnerability.
2. Add the checks to the "Protect main" ruleset as required status checks: `Gitleaks` first (its baseline is already clean), then `Semgrep`, `CodeQL (javascript-typescript)` and `CodeQL (actions)`. Don't require `Trivy`: it doesn't run on every pull request, and a required check that never reports blocks the merge.
3. Optionally set code scanning merge protection in the same ruleset, so new CodeQL alerts of high severity or above block a merge.
