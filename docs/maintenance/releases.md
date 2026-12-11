# Releases and release channels

Albarque ships on three channels. All three use the same data folder, so
whichever one you open shows the same mail, notes and settings.

| Channel | Version | Where it comes from | Who gets it |
| --- | --- | --- | --- |
| Stable | `0.2.0` | GitHub release, marked latest | Everyone by default; the website's main download |
| Preview | `0.2.0-beta.1` | GitHub pre-release (`release.yml`) | Copies on the Preview channel |
| Dev | `0.2.1-dev.42` | GitHub pre-release (`dev-build.yml`) | Copies on the Dev channel. Recommended only for people who want to help develop Albarque |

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
2. `gh workflow run release.yml -f version=0.2.0`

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
