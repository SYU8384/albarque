# Contributing to Albarque

Thank you for helping. Bug reports, ideas and pull requests are all welcome.

## Reporting a problem

Open an issue on [GitHub](https://github.com/SYU8384/albarque/issues). Say what you did, what you expected and what happened, and include your system and the version from Settings > Desktop app. Remove anything private, such as names, addresses or the text of your mail, before you post: issues are public.

Report security problems privately, as [SECURITY.md](SECURITY.md) describes.

## Making a change

1. Fork the repository and make a branch from `main`.
2. Install with `npm ci` (Node.js 24).
3. Make your change, with tests. The project uses Vitest for the app and server, `node --test` for scripts, and Playwright for end-to-end checks.
4. Before you open a pull request, run:

   ```sh
   npx tsc --noEmit
   npx vitest run <the test files you touched>
   npm run lint
   ```

5. Open a pull request that says what changed and why, and how you checked it.

Read [DESIGN.md](DESIGN.md) before changing the interface, and [CONTEXT.md](CONTEXT.md) for the words the code uses. Text the app shows lives in `messages/` in English, Japanese and Simplified Chinese; add all three when you add a message.

## Developing in the browser

You don't need to rebuild or reinstall the app to try a change. `npm run dev:web` runs Albarque's own server, in local mode, for a normal browser, and reloads as you edit.

```sh
npm run dev:web
```

Open the sign-in link it prints once. After that, use `http://localhost:3100` in the same browser.

### Using your own data

Quit the installed app (right-click its tray or menu bar icon, then Quit), then run `npm run dev:web`.

Each run copies the app's data into `~/.albarque-dev` first. You can reopen the app as soon as it says "Copied". If the app is still running, dev:web skips the copy and uses the one you already have. `npm run dev:web -- --keep` always keeps the current copy, for example to continue with changes you made in the browser. `--sync` copies and stops with a message when the app is running.

- It is a copy. Nothing you change in the browser reaches the app's database, and code or migrations on your branch can't damage it.
- The sign-ins in the copy are real. Archiving, deleting, replying to an invitation and the like can change your real mailbox and calendar.
- Background work is off, so mail doesn't sync by itself and messages you send stay queued. `--background` turns it on; then queued messages really are sent.
- Sends that were waiting in the app's queue are cancelled in the copy, so they can't go out twice.
- Each copy replaces the last one, so changes made in the browser are gone on the next run unless you use `--keep`.
- After switching away from a branch that added a migration, quit the app and run dev:web again to get a fresh copy.

In WSL, dev:web copies the data of the app installed on Windows. To copy from somewhere else, use `--from <data folder>`. With no installed app you start with empty data.

### What the browser doesn't cover

Window, tray, notifications, updates and the Settings > Desktop app page belong to Electron. Check changes to those with `npm run desktop`. Before a release, check the packaged build too.

Changes to pages, components, styles and API routes appear at once. Restart `dev:web` after changing `desktop/`, `scripts/`, `next.config.mjs`, `src/instrumentation.ts` or a migration.

## Contributor licence agreement

Before your first pull request is merged, you'll be asked to agree to the project's contributor licence agreement (CLA). You keep the copyright in your work. The agreement gives the project the right to distribute your contribution under the AGPL v3 and future licences.

Read the [agreement](CLA.md) before you start. When you open your first pull request, the CLA assistant adds a comment with a link. Sign in with GitHub there and agree. It takes a minute, you do it once, and it covers all your later pull requests. The pull request can't be merged until you've signed.

The agreement also commits the project to keep your contribution available under the AGPL v3 or a later version.

## Code of conduct

Everyone taking part is expected to follow the [code of conduct](CODE_OF_CONDUCT.md).
