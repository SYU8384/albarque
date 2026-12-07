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

## Contributor licence agreement

Before your first pull request is merged, you'll be asked to agree to the project's contributor licence agreement (CLA). You keep the copyright in your work. The agreement gives the project the right to distribute your contribution under the AGPL v3 and future licences.

Read the [agreement](CLA.md) before you start. When you open your first pull request, the CLA assistant adds a comment with a link. Sign in with GitHub there and agree. It takes a minute, you do it once, and it covers all your later pull requests. The pull request can't be merged until you've signed.

The agreement also commits the project to keep your contribution available under the AGPL v3 or a later version.

## Code of conduct

Everyone taking part is expected to follow the [code of conduct](CODE_OF_CONDUCT.md).
