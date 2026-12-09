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

## Stable release

1. Raise `version` in `package.json` and `package-lock.json` (for example
   `0.2.0`), land it on main, and let CI pass on that commit.
2. `gh workflow run release.yml`

The workflow builds the installers on Windows, macOS and Linux into a draft
release and publishes it as the latest release once all three have uploaded.
Installed copies find it within a few hours.

## Preview release

1. Set `version` to a beta of the next version, such as `0.2.0-beta.1`, land
   it on main, and let CI pass.
2. `gh workflow run release.yml -f channel=preview`

The release is published as a GitHub pre-release, which `/releases/latest`,
and so stable copies, skip. Raise the number (`-beta.2`) for each new
preview, and drop the suffix (`0.2.0`) for the stable release that follows.
The workflow refuses a beta version on the stable channel and a plain version
on the preview channel.

## Dev release

`gh workflow run dev-build.yml` (from main; `--ref <branch>` builds a branch,
but keep dev releases to main so Dev users get what has landed).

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
