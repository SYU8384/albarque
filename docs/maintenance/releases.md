# Releases and release channels

Albarque ships on three channels. All three use the same data folder, so
whichever one you open shows the same mail, notes and settings.

| Channel | Version | Where it comes from | Who gets it | Updates itself |
| --- | --- | --- | --- | --- |
| Stable | `0.2.0` | GitHub release, marked latest | Everyone; the website links to it | Yes |
| Preview | `0.2.0-beta.1` | GitHub pre-release | Copies with **Settings > Desktop app > Get preview updates** on | Yes, to newer previews and stable versions |
| Development | `0.2.0-dev.42` | A run of the Development build workflow | Whoever downloads it from the run | No |

## Stable release

1. Raise `version` in `package.json` and `package-lock.json` (for example
   `0.2.0`), land it on main, and let CI pass on that commit.
2. `gh workflow run release.yml`

The workflow builds the installers on Windows, macOS and Linux into a draft
release and publishes it as the latest release once all three have uploaded.
Installed copies find it within a few hours (`desktop/updates.mjs`).

## Preview release

1. Set `version` to a beta of the next version, such as `0.2.0-beta.1`, land
   it on main, and let CI pass.
2. `gh workflow run release.yml -f channel=preview`

The release is published as a GitHub pre-release. `/releases/latest`, and so
the website, skip it. Its installers write `beta.yml` (`beta-mac.yml`,
`beta-linux.yml`) rather than `latest.yml`, which only copies with preview
updates on read. Raise the number (`-beta.2`) for each new preview, and drop
the suffix (`0.2.0`) for the stable release that follows.

The workflow refuses a beta version on the stable channel and a plain version
on the preview channel.

People with preview updates on get whichever is newest: the latest preview or
the latest stable version. Turning it off never downgrades: a copy on
`0.2.0-beta.3` stays there until `0.2.0` or later is out.

Anyone who can see the repository can download a pre-release from the
Releases page. Keep a preview to a small group by sharing the setting, not
the link; to restrict it to named people, the releases would have to move to
a separate private place, which the app doesn't support today.

## Development build

`gh workflow run dev-build.yml` (Windows, from main). Add `-f os=all`,
`-f os=macos` or `-f os=linux` for other systems, and `--ref <branch>` to
build a branch. When the run finishes, download the build from the run's
**Artifacts** section (`gh run download <run id>`). It is kept for 14 days.
Downloads need a GitHub account with access to the repository.

The build is portable: unpack the zip (or run the AppImage) anywhere and start
Albarque from there. It doesn't touch the installed copy, never updates
itself, and doesn't change "open at login". Settings shows it as a
Development build.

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
