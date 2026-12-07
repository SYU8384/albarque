# Security

Albarque handles mail, mail passwords and AI keys, so security reports matter a great deal to us.

## Reporting a problem

Please don't open a public issue for a security problem. Instead, report it privately through [GitHub's private vulnerability reporting](https://github.com/SYU8384/albarque/security/advisories/new), or by email to:

> [security@albarque.com](mailto:security@albarque.com)

Include the version, your system, and the steps to show the problem. We'll reply within a week, keep you informed while we fix it, and credit you when the fix is released unless you'd rather we didn't.

## Supported versions

Only the latest release gets security fixes. Installed copies update themselves, so most people are on it within a day of a release.

## How Albarque protects your data

- Everything stays in the data folder on your computer. Albarque has no server of its own.
- Mail passwords, sign-in tokens and AI keys are encrypted with a key held in your system's keychain (Windows Credential Manager, macOS Keychain, or a Linux keyring). Settings > Desktop app warns you when no keyring is available.
- The app's built-in server listens only on this computer and only answers the Albarque window.
