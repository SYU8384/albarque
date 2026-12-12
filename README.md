# Albarque

Albarque is a desktop email client with an AI assistant named Alba, after the albatross in its logo. It sorts new mail, drafts replies in your voice, keeps track of what you owe people, and turns mail into tasks, calendar entries and notes. Nothing is sent without your approval.

It runs on your own computer. Your mail, notes and settings stay in a data folder on that computer, and there is no Albarque account or server. Mail goes only to your mail provider, and text for AI work goes only to the AI provider you choose.

Albarque is in early development. Expect rough edges, and keep your own backups.

## What it does

- **Mail.** Gmail, Outlook and other IMAP accounts in one inbox, with categories, rules, saved replies and scheduled sending.
- **Alba, the AI assistant.** Ask about your mail and work, get a daily briefing on Today, and review the replies and changes it proposes.
- To search the public web from a chat with Alba, enter `/search` followed by the exact query to share. Use `/open` followed by a public URL to read that page.
- **Projects, calendar and people.** Conversations linked to projects, events found in mail, and a record of the people you write to.
- **Your choice of AI.** Use OpenAI, Anthropic, OpenRouter or any OpenAI-compatible service with your own key, or a model running on your computer through Ollama or LM Studio. Settings > AI usage shows the tokens each task used and an estimate of what it cost.
- **Updates.** Installed copies check for new releases and update themselves.

Open **Settings → Help** for step-by-step guides. Contributors maintain the [feature registry](docs/feature-registry/README.md) alongside the implementation.

## Install

Download the installer for your system from the [Releases](https://github.com/SYU8384/albarque/releases) page:

- **Windows:** `Albarque Setup <version>.exe`
- **macOS:** the `.dmg` file
- **Linux:** `Albarque-<version>.AppImage`, or the `.deb` package

The v0.1.3 installers were unsigned. The release workflow now requires signed Windows and macOS installers and signed Linux AppImage update metadata. Verify the version and publisher before installation.

## Build from source

You need Node.js 24 and npm.

```sh
npm ci
npm run desktop:build     # build the app
npm run desktop:start     # run it
npm run desktop:package   # make an installer for this system in dist-desktop/
```

While developing, `npm run dev:web` runs the app in your browser with hot reload; see [CONTRIBUTING.md](CONTRIBUTING.md#developing-in-the-browser).

Run the tests with `npx vitest run` and the type check with `npx tsc --noEmit`.

## Where your data lives

| System | Data folder |
|---|---|
| Windows | `%APPDATA%\Albarque` |
| macOS | `~/Library/Application Support/Albarque` |
| Linux | `~/.config/Albarque` |

Settings > Desktop app shows the folder and opens it. Albarque uses the system keychain to protect mail passwords and AI keys. If the keychain is unavailable, Albarque asks before using weaker on-disk storage. Uninstalling Albarque leaves the data folder in place.

## Contributing

For questions and feedback, write to support@albarque.com, or use Feedback in the app. To contribute, see [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, see [SECURITY.md](SECURITY.md) rather than opening a public issue.

## Licence

Albarque is free software under the [GNU Affero General Public License v3.0](LICENSE). The AI model list and prices come from [models.dev](https://models.dev) (MIT licence).
