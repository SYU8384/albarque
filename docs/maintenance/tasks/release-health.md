# Release and update health

Check that the latest release is complete and that installed copies of Albarque can update to it. Follow [scheduled maintenance](../README.md) for the limits and the report. This is an operational check: it reads live state from GitHub and changes nothing.

## Scope

1. **Latest release.** Run `gh release view --repo SYU8384/albarque --json tagName,isDraft,isPrerelease,publishedAt,assets`. Record the tag and publish time. Check that it has:
   - a Windows installer (`.exe`) and `latest.yml`;
   - a macOS disk image or zip and `latest-mac.yml`;
   - a Linux AppImage and `latest-linux.yml`.

   For each update file, download it with `gh release download` into a temporary directory and check that every file it names is among the release assets and that its version equals the tag without the `v`.
2. **Reachable without a login.** Installed copies have no GitHub login. Request each update file's download URL anonymously (`curl -sSIL` with no token) and record the final status code. Anything but 200 means installed copies cannot see the release.
3. **Unreleased work.** Compare `version` in `package.json` on `origin/main` with the latest tag, and count the commits on `origin/main` since that tag. More than 30 commits, or more than 30 days since the last release, is worth reporting.
4. **CI on main.** Run `gh run list --repo SYU8384/albarque --workflow ci.yml --branch main --limit 5 --json conclusion,headSha,createdAt,event` and report the newest result and any failure since the last report.
5. **Drafts left behind.** List draft releases (`gh release list --repo SYU8384/albarque --json tagName,isDraft`). A draft older than a day means a release run stopped half way.

Record the time of each observation. If `gh` is not signed in, report BLOCKED for steps 1, 3, 4 and 5 and still run step 2.
