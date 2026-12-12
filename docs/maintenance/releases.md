# Releases and release channels

Albarque ships on three channels. All three use the same data folder, so
whichever one you open shows the same mail, notes and settings.

| Channel | Version | Where it comes from | Who gets it |
| --- | --- | --- | --- |
| Stable | `0.2.0` | GitHub release, marked latest | Everyone by default; the website's main download |
| Preview | `0.2.0-beta.1` | GitHub pre-release (`release.yml`) | Copies on the Preview channel |
| Dev | `0.2.1-dev.42` | GitHub pre-release (`dev-build.yml`) | Copies on the Dev channel. Recommended only for people who want to help develop Albarque |

## Runbook: "build from main and release a new version"

This section is written so that an agent starting with no other context can
do a whole release. The rest of this page explains how the pieces work.

**Ground rules**

- Only the owner (`SYU8384`) starts workflow runs. Never dispatch
  `release.yml` or `dev-build.yml`, and never re-run a failed release run, on
  your own initiative. Do every check below, then ask the owner to approve
  the exact command (version included) and dispatch it only after they say
  yes in this conversation. Their request to "release a new version" covers
  the merge-back pull request in step 6, but not a different version from
  the one they approved.
- Work in your own clone or a separate worktree made from `origin/main`.
  Other sessions may share a checkout; never switch its branch.
- `main` is protected: every change, including release-notes edits, lands
  through a pull request with a passing `Type check, lint and tests` check.
  Never push to `main` or force-push.
- `gh pr`, `gh run` and `gh workflow` may be unavailable in some agent
  environments. Each step gives a `gh api` (REST) form that works everywhere.

Copy this checklist into your notes and tick it off:

```text
[ ] 1. main CI is green on the commit you will release
[ ] 2. top release-notes entry is undated, is the version you propose, and lists only what stable shows
[ ] 3. version chosen (see "Version numbers") and approved by the owner with the command
[ ] 4. release run dispatched by the owner (or by you on their explicit yes) and watched to the end
[ ] 5. published release and update feed verified
[ ] 6. merge-back pull request merged with a merge commit
[ ] 7. hidden-feature notes put back as the next undated entry (if any were taken out)
[ ] 8. owner told the result; dated line for their plan document handed over
```

### 1. Check main

```sh
git fetch origin main
git rev-parse origin/main
gh api "repos/SYU8384/albarque/actions/workflows/ci.yml/runs?branch=main&per_page=5" \
  --jq '.workflow_runs[] | [.head_sha[0:7], .event, .status, .conclusion] | @tsv'
```

The release waits for a successful CI run (a `push` or `workflow_dispatch`
run) on the exact `main` commit it starts from, and fails if that run fails.

- Newest `main` commit shows `success`: go on.
- Still running: wait for it; a release started now would wait too.
- Failed: stop. Find the failing job, fix it in a pull request, and start
  again from the new `main` commit.
- No run for the newest commit: the last push changed only Markdown, `docs/`
  or `.agents/loops/`, which skip CI. Ask the owner to run
  `gh workflow run ci.yml` on main (REST:
  `gh api -X POST repos/SYU8384/albarque/actions/workflows/ci.yml/dispatches -f ref=main`).
- Also check that no `release/v*` branch is left from an unfinished release
  (`gh api "repos/SYU8384/albarque/branches?per_page=100" --jq '.[].name' | grep '^release/'`)
  and that no merge-back pull request is still open. Finish that first.

### 2. Check the release notes

```sh
node -e 'const l=require("./src/lib/release-notes/ledger.json");for(const r of l.releases.slice(0,2)){console.log(r.version,r.date,"-",r.title.en);for(const h of r.highlights)console.log("  ",h.kind,h.text.en.slice(0,100))}'
grep -n "UNRELEASED" src/lib/server/extensions/catalog.ts
```

The top entry of `src/lib/release-notes/ledger.json` must:

- have `"date": null` (it is the only undated entry);
- have the version you are about to release (the run refuses anything else);
- have at least one highlight, with English, Chinese and Japanese text;
- announce nothing a stable build hides. Extensions listed in `UNRELEASED`
  in `src/lib/server/extensions/catalog.ts` (empty when every extension has shipped) are hidden
  in stable. Check the title too: an entry titled after a hidden feature
  needs a new title in all three languages.

If the entry needs changes, open a pull request with only the ledger edit.
Move the hidden lines out and keep them (in the pull request description, so
step 7 can put them back). If nothing releasable is left, stop and tell the
owner: there is nothing to release yet. Wait for the pull request's CI, merge
it, then go back to step 1 for the new `main` commit.

To check what is in the release, compare with the previous tag:
`git log --oneline v<previous>..origin/main`. Every user-visible change
should have a line in the entry; a pull request that forgot its notes needs a
ledger pull request now.

### 3. Choose the version and ask

Propose a version by the rules in "Version numbers" below. Then ask the owner,
in one message, with:

- the version and why (for example "0.1.9: patch, fixes and small features");
- the `main` commit (short SHA) and its CI result;
- the release notes title and highlight count, and any lines you moved out;
- the exact command:

```sh
gh workflow run release.yml --ref main -f version=0.1.9
# REST form:
gh api -X POST repos/SYU8384/albarque/actions/workflows/release.yml/dispatches \
  -f ref=main -f 'inputs[version]=0.1.9'
```

Do not dispatch before the owner says yes. To try the run first without
publishing anything, the owner can add `-f publish=false` (REST:
`-F 'inputs[publish]=false'`); a dry run works from any branch.

### 4. Watch the run

```sh
gh api "repos/SYU8384/albarque/actions/workflows/release.yml/runs?per_page=1" \
  --jq '.workflow_runs[0] | [.id, .status, .conclusion, .html_url] | @tsv'
gh api "repos/SYU8384/albarque/actions/runs/<run id>/jobs" \
  --jq '.jobs[] | [.name, .status, .conclusion] | @tsv'
```

(`gh run watch <run id> --exit-status` works where `gh run` does.) Releases have
taken 12 to 30 minutes; the macOS packaging is the slowest job. Check
every few minutes rather than in a tight loop. The jobs, in order: `prepare`
(sets the version, dates the notes, pushes `release/vX`), `CI on main`
(waits for CI), `Build the app`, packaging on Windows, macOS and Linux, then
`release` (publishes and opens the merge-back pull request).

If it fails, see "When a release fails" below, and tell the owner before
anything is run again.

### 5. Verify the release

```sh
gh api repos/SYU8384/albarque/releases/tags/v0.1.9 --jq '[.tag_name, .draft, .prerelease, .published_at] | @tsv'
gh api repos/SYU8384/albarque/releases/tags/v0.1.9 --jq '.assets[].name'
# Stable only:
gh api repos/SYU8384/albarque/releases/latest --jq .tag_name
curl -fsSL https://github.com/SYU8384/albarque/releases/latest/download/latest.yml | head -3
```

- The release for the tag is not a draft. A stable release is not a
  pre-release, and `releases/latest` is its tag. A preview is a pre-release
  and is never `releases/latest` (that stays on the last stable release);
  check it by its tag only, and its `beta*.yml` files from its own assets.
- The assets include the Windows installer, the macOS images, the AppImage
  and `.deb`, and the update files `latest.yml`, `latest-mac.yml` and
  `latest-linux.yml` (a preview has `beta*.yml` instead).
- Each `latest*.yml` names the new version: that is the update feed installed
  copies read. `latest-linux.yml` ends with an `albarqueSignature` line when
  the Linux update key is configured.
- The release page shows the English notes from the ledger.

### 6. Merge the release back into main

The run opens a pull request "Release X back into main" from `release/vX`
(or, if the repository doesn't allow that, links one for you to open). It
holds only the version and the notes' date.

```sh
gh api "repos/SYU8384/albarque/pulls?head=SYU8384:release/v0.1.9&state=open" --jq '.[] | [.number, .mergeable_state] | @tsv'
# If main moved since the release started (mergeable_state "behind"):
gh api -X PUT repos/SYU8384/albarque/pulls/<number>/update-branch
# When the required checks pass, merge with a MERGE COMMIT, never squash or rebase:
gh api -X PUT repos/SYU8384/albarque/pulls/<number>/merge -f merge_method=merge
```

A merge commit keeps the tagged "Release X" commit in `main`'s history, so
the next release and `git describe` find it. Merge it before anything else
releases.

### 7. Put hidden-feature notes back

If step 2 moved lines out, open a pull request that adds them back as a new
undated entry at the top of the ledger, for the next version (for example
`0.1.10`), with a title that fits them. Merge it after CI.

### 8. Report

Tell the owner: the version, the release link, the merge-back pull request,
and anything that went wrong. The owner keeps a plan document outside this
repository; give them its line to add (or add it, if your setup can reach
that document):

```text
    v0.1.9 released 2026-12-12 (<release commit short SHA>, merge-back PR <n>): <title of the notes>.
```

### When a release fails

| Symptom | Cause | What to do |
| --- | --- | --- |
| `CI on main` fails: "CI hasn't passed on this main commit" | Main's CI failed or never ran on that commit | The run deletes `release/vX`. Fix main (or have CI run, step 1), then ask the owner to dispatch again. |
| `prepare` fails at "Set the version" with "notes ... are missing" / "are not the newest entry" / "have no highlights" | The ledger's top entry doesn't match the version | Fix the ledger in a pull request (step 2), or propose the version the ledger has. |
| `prepare` fails: "X is older than Y" | The version is lower than `package.json` on main | Choose a higher version. Never reuse one. |
| `prepare` fails: "release/vX already exists with a different commit" | A failed earlier attempt left its branch on an older main commit | If `vX` isn't tagged, ask the owner to delete `release/vX`, then dispatch again. |
| A step fails with a GitHub `502`/`500` or a timeout while polling | GitHub had a hiccup | Nothing is wrong with the release. Ask the owner to re-run the failed jobs (`gh api -X POST repos/SYU8384/albarque/actions/runs/<run id>/rerun-failed-jobs`): that keeps `prepare`'s commit, and `release` reuses its unpublished draft. Re-running the whole run also reuses the `release/vX` commit, but only on the same UTC date: a stable release dates its notes with the day the run prepares it, so on a later date `prepare` stops with "already exists with a different commit". Then, if `vX` isn't tagged, delete `release/vX` and any unpublished `vX` draft, and dispatch again. |
| `release` fails: "Tag already exists" | That version is already tagged | The version is used. Pick the next one. |
| Merge-back pull request is "behind" or its checks are missing | Main moved during the release | `update-branch` (step 6), wait for CI, then merge. If CI didn't start on `release/vX`, ask the owner to run `gh workflow run ci.yml --ref release/vX`. |

## Version numbers

Versions are `MAJOR.MINOR.PATCH`, with `-beta.N` for previews and
`-dev.N`/`-test.N` made by the workflows. Every version is greater than the
one before it, and a version is never reused or skipped: the run refuses an
older version, and a tag can't be published twice.

While Albarque is `0.x`:

- **Patch** (`0.1.8` to `0.1.9`): the default for every release, whether it
  holds fixes, small or large features, or database migrations that only add
  things (the app backs up the database before migrating, and an older build
  warns before opening newer data). `0.1.1` to `0.1.8` were all patch
  releases, including big ones such as `0.1.5` (extensions and Alba).
  After `0.1.9` comes `0.1.10`, not `0.2.0`.
- **Minor** (`0.1.x` to `0.2.0`): only when the owner names a milestone, such
  as the public launch or a large feature leaving `UNRELEASED`, or for a data
  change an older build can't safely open. Propose it; don't choose it alone.
- **Major** (`1.0.0`): the owner decides.
- **Preview** (`X.Y.Z-beta.N`): a beta of the next stable version `X.Y.Z`,
  starting at `-beta.1` and counting up for each preview of that version. The
  stable release that follows is the plain `X.Y.Z`. A beta needs the undated
  ledger entry for `X.Y.Z`, the same as the stable release.
- **Dev and test builds** need no choice: `dev-build.yml` uses the next patch
  (or a beta's base) plus `-dev.<run>` or `-test.<run>`.

Who decides: the agent proposes the version from the ledger and the commits
since the last tag, with the reason, and the owner approves it with the
dispatch command (step 3). The ledger's top entry carries the proposed
version, so a different choice means renaming that entry in a pull request
first.

## Choosing a channel

Users pick a channel in **Settings > Desktop app > Updates > Update
channel** (`updateChannel` in `desktop.json`; `desktop/updates.mjs`). Until
they choose, a copy follows the channel it was downloaded from, so a preview
installer stays on previews and a dev installer on dev builds. A
`previewUpdates` setting from 0.1.3 counts as Preview (on) or Stable (off),
and choosing a channel also writes `previewUpdates`, so a 0.1.3 copy opening
the same data keeps a similar choice.

- **Stable** reads `/releases/latest` only, so it never sees a pre-release.
- **Preview** takes the newest preview or stable release, whichever was
  published last. It skips dev builds.
- **Dev** takes the newest dev build. It doesn't take stable or preview
  releases: the next dev build, made from main after them, includes them.

A copy never installs an older version. Moving to a less stable channel
updates straight away when that channel has something newer. Moving back
(Dev to Preview or Stable, Preview to Stable) keeps the installed version
until the chosen channel has a newer one: a copy on `0.2.1-dev.42` that
switches to Stable stays there until `0.2.1` or later is out.

Each pre-release carries its own update files, named after its channel
(`beta.yml`, `dev.yml`, with `-mac` and `-linux` versions;
`electron-builder.config.cjs`); stable releases carry `latest*.yml`.

The website's download page links the stable installers as the main
download, with a quieter section for Preview and Dev that points to the
pre-releases on GitHub and to the Settings choice.

## Owner setup before the first signed release

1. Under **Settings > Rules > Rulesets**, add an active branch rule for `main` requiring a pull request and the `Type check, lint and tests` check from GitHub Actions. Block force pushes and deletion. Require approval if another trusted maintainer can review. The three desktop builds (build, package, smoke test) run on every pull request that touches more than docs or the website (or, on a `release/v*` branch, more than the version lines and the notes' date; the check then passes without them, since the release run built those installers), and on main (releases and test builds make the installers themselves); to block merges on them too, also require the `Desktop builds` check. The release workflow publishes only after a successful CI run on the exact main commit it starts from and supports manually running CI after a documentation-only push. It pushes its version commit to a `release/v*` branch, so keep those branches unprotected. To let the run open the merge-back pull request itself, turn on **Settings > Actions > General > Allow GitHub Actions to create and approve pull requests**; otherwise the run links one for you to open.
2. Enable **Settings > General > Releases > Enable release immutability** before publishing. Protect `v*` tags against updates and deletions. If keeping the automatic three-release dev retention, exclude `v*-dev.*` from the deletion restriction. Keep stable and beta tags protected. The release job needs to be able to create a fresh version tag.
3. Under **Settings > Environments**, create `release-signing` and `release`. In **Deployment branches and tags**, select only the `main` branch for each. Add a trusted reviewer if available. Store private signing credentials as **environment secrets**. Under **Actions > General**, select **Read repository contents and packages permissions**. Turn on permission to create and approve pull requests only if the release run should open its merge-back pull request itself (see above); left off, the run links one for you to open.
4. Configure the signing material below. Preserve access to the same signing identities for later versions. Store the original private keys securely offline. Enter multiline PEM values with the original line breaks.
5. Under repository security settings, enable **Secret scanning**, **Push protection**, **Dependabot alerts**, **Dependabot security updates**, and **Private vulnerability reporting**. Check the Security tab for existing alerts. New releases and websites become public only through the usual deployment process.

| Location | Names | Purpose |
| --- | --- | --- |
| `release-signing` environment secrets | `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | Windows Authenticode certificate and password if the issuer supports this method. Set the environment variable `ALBARQUE_WINDOWS_PUBLISHER` to the certificate subject’s common name. |
| `release-signing` environment, for Azure signing | Variables `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `ALBARQUE_SIGNING_ENDPOINT`, `ALBARQUE_SIGNING_ACCOUNT`, `ALBARQUE_SIGNING_PROFILE`, `ALBARQUE_WINDOWS_PUBLISHER` and secret `AZURE_CLIENT_SECRET` | Windows signing with Microsoft’s managed signing service. Choose one Windows signing method. |
| `release-signing` environment secrets | `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` | Apple Developer ID Application certificate export and notarization credentials. Set `APPLE_TEAM_ID` as an environment variable. |
| Repository Actions variable | `LINUX_UPDATE_PUBLIC_KEY` | Public Ed25519 key in PEM format, embedded into the Linux app. Accessible to both protected environments. |
| `release` environment secret | `LINUX_UPDATE_PRIVATE_KEY` | Corresponding private Ed25519 PEM for signing the AppImage version and digest. Keep the private key confined to the publish job. |
| `release-signing` environment secrets | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID` | Desktop OAuth registrations for the distributed app. Treat values shipped in native installers as public client registration data. Keep confidential server registrations separate. |

For the first signed rollout, use a fresh version. On a clean system for each platform, verify the publisher or release attestation, install a preview, then test an upgrade to a second signed preview using a disposable profile. An older unsigned installation cannot authenticate its first upgrade with the protections in the new client. Direct existing users to the verified installer. The Linux signature check applies to AppImage updates. Users installing a `.deb` manually can verify its GitHub release attestation.

For a development checkout with existing values in `desktop/oauth-clients.json`, run `node scripts/write-oauth-clients.mjs` once after integrating this change. Check the provider status it prints and that `git check-ignore desktop/generated/oauth-clients.json` succeeds. Then restore the tracked template to its blank committed contents. The generator preserves the ignored registration on subsequent runs.

## Website and mail domain

- In Cloudflare for `albarque.com`, enable **SSL/TLS > Edge Certificates > Always Use HTTPS**. Verify that both HTTP download URLs (apex and `www`) redirect to HTTPS and that the final HTTPS page sends `Strict-Transport-Security` after deploying `website/_headers`. The header covers each responding host for 180 days.
- In **Web Analytics > Manage site**, select **Disable** for the site so the delivered HTML matches the published privacy policy. Verify the public homepage and privacy page after deployment.
- In **DNS > Records**, create a TXT record named `_dmarc`. After creating a working reporting mailbox or routing alias, set its value to `v=DMARC1; p=none; rua=mailto:dmarc@albarque.com`. Inventory legitimate senders and confirm alignment with SPF or DKIM using delivered messages and aggregate reports before moving to quarantine or reject.

## Release notes

The release notes ship inside the app, in
`src/lib/release-notes/ledger.json`, in English, Simplified Chinese and
Japanese. The bell in the top bar lists the notes of every version up to the
installed one. After an update, the newest notes open in a panel on the
right the first time Albarque starts. Closing the panel marks them read on
that device (`albarque.releaseNotes.seen` in the window's storage, which
lives in the shared data folder, so all channels share it).

- Add each user-visible change to the entry for the next version as it
  lands, newest version first, with `"date": null` until it ships. Each
  highlight has a kind (`feature`, `change`, `fix` or `security`) and the
  same text in all three languages. Write what a user sees, not how it was
  built. Leave out build, CI and documentation work.
- Preview and dev builds show the entry for the version they lead to, marked
  "In this preview" or "In this dev build" (`0.2.0-beta.1` and
  `0.2.0-dev.42` both show `0.2.0`). The panel opens again when that entry
  gains a highlight.
- At a stable release, set the entry's `date`. A test fails if
  `package.json` names a version with no entry, so the version bump needs its
  notes.
- Keep shipped entries as they are. A later correction goes in the next
  version's notes.

## Stable release

1. Make sure the notes for the version are in the release notes (see above),
   undated, as the top entry. They are added as changes land. Check that the
   entry, title included, announces nothing still hidden in stable, such as an
   extension listed in `UNRELEASED` in `src/lib/server/extensions/catalog.ts`.
   Take those lines out before the release (only one undated entry is allowed,
   and it must be the release's) and add them back as the next version's
   undated entry once the release is merged back into main.
2. Ask the owner to approve the version, then
   `gh workflow run release.yml -f version=0.2.0` (the full checklist is in
   the runbook above).

One run does the rest, in about ten minutes even when started right after a
merge:

- It sets the version in `package.json` and `package-lock.json` and dates the
  notes (`scripts/release-version.mjs`), runs the release notes tests, and
  commits that as "Release 0.2.0" on top of the main commit. The commit goes
  to a `release/v0.2.0` branch, not to main, so main's protection stays as it
  is: nothing but the version and the date changed, and everything else
  passed CI on main.
- One Linux job builds the app (`npm run desktop:build`), and read-only jobs
  package and sign it on the three platforms from that commit.
- Meanwhile it waits for CI to pass on the main commit it started from.
  Nothing is published until it has. If CI fails, the run removes the
  `release/v0.2.0` branch it pushed; fix main and start again.
- The `release` job checks the files, signs the AppImage update metadata,
  attaches all assets to a draft tagged on that commit, and publishes it as
  the latest release, with the English notes on the release page.
- Last, it opens the pull request from `release/v0.2.0` into main (or links
  one to open, if the repository doesn't let it). Merge it with a merge
  commit (not squash), so the release commit and its tag are on main, before
  the next release. The run starts CI on the branch when it pushes it, so the
  checks are usually done by then; they skip the desktop builds, because only
  the version and the notes' date changed.

Leave out `-f version=` to release the version that is already on main (the
old way: a version bump pull request first).

To try the whole run without publishing, add `-f publish=false`. A dry run
works from any branch (`--ref my-branch`), pushes nothing, builds unsigned
installers and keeps them on the run for three days.

Until a platform's signing material is configured, its build ships unsigned
and the run shows a warning: Windows needs `ALBARQUE_WINDOWS_PUBLISHER` plus a
certificate or Azure signing, macOS needs the Developer ID and notarization
values, and Linux needs the update key pair. An AppImage built without the
public key does not update itself, because it has no key to check a download
against. Once the values are added, the same workflow signs and verifies again.
Installed copies find it within a few hours.

## Preview release

`gh workflow run release.yml -f version=0.2.0-beta.1`

The same run, for a beta of the next version. It doesn't date the notes: the
preview shows the undated entry for the version it leads to. The release is
published as a GitHub pre-release, which `/releases/latest`, and so stable
copies, skip. Raise the number (`-beta.2`) for each new preview, and use the
plain version (`0.2.0`) for the stable release that follows. The run refuses
a version older than the one on main, and notes that are missing or not the
newest entry.

## Speed

CI runs its checks as parallel jobs (type check and lint, three test shards,
the web build); the required `Type check, lint and tests` check waits for all
of them. Every job installs through `.github/actions/setup`, which keeps the
npm downloads, the Next.js build cache and the Electron and electron-builder
downloads between runs. Caches are per branch and every branch can read
main's, so pull requests and releases start warm from main's last push.

The desktop app's Next.js build is the same JavaScript on every system, so CI
and releases build it once on Linux and hand it to the Windows, macOS and
Linux jobs, which only package (and in a release, sign) it. CI on pull
requests and on main stops at the packaged smoke test; only releases and test
builds make installers.

## Dev release

`gh workflow run dev-build.yml` publishes from a CI-verified `main` commit. Use a portable test build for a feature branch.

No version change is needed. The workflow builds the installers for all
three systems with a version after the one in `package.json`: the next patch
for a plain version (`0.1.3` gives `0.1.4-dev.<run>`), or the same version
for a beta (`0.2.0-beta.1` gives `0.2.0-dev.<run>`), so a dev build always
sorts after what it was built from. It publishes them as a GitHub
pre-release titled "(development)" and deletes all but the newest three dev
releases (and their tags), because the release feed the app reads lists only
the newest few releases and must keep room for the latest preview.

## Test build

`gh workflow run dev-build.yml -f publish=false` (Windows). Add `-f os=all`,
`-f os=macos` or `-f os=linux` for other systems, and `--ref <branch>` to
build a branch. This is for trying a change before it lands. Nothing is
published: download the build from the run's **Artifacts** section
(`gh run download <run id>`). It is kept for 14 days.

The build is portable, with a version such as `0.1.4-test.43`: unpack the
zip (or run the AppImage) anywhere and start Albarque from there. It doesn't
touch the installed copy, never updates itself, and doesn't change "open at
login". Settings shows it as Dev and says it does not update itself.

## Sharing one data folder safely

Every channel opens the same data folder, so:

- **One copy at a time.** The data folder carries the single-instance lock.
  Opening a second copy brings the running one to the front; if it is a
  different version, the running one says to quit it first.
- **Backup before migrations.** Before a version runs database migrations on
  an existing database, it copies the `database` folder to
  `database-backups/<time>-before-<first migration>` in the data folder and
  keeps the newest three copies. If the copy fails, the migration doesn't run
  and the app doesn't start.
- **Older version, newer data.** If the database has migrations this version
  doesn't ship (a development or preview build ran first), the app asks
  before opening it: **Quit** (the default) or **Open anyway**. Opening
  anyway is usually fine when the newer migrations only added things, but
  the older code doesn't know about them.

To go back to a backup: quit Albarque, rename `database` to something else,
copy the backup folder in its place and name it `database`, then start the
version that matches it (the folder name says which migration came next).
