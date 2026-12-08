# Monthly full audit

Audit the whole of `main` at one pinned commit. Follow [scheduled maintenance](../README.md) for the pinned copy, the limits and the report. The weekly audit looks at changes; this one looks at what has drifted over time.

## Scope

1. **Glossary.** For each term in `CONTEXT.md`, check that the code still uses it in the sense the entry gives, and that no _Avoid_ term has crept into code, comments or `messages/en.json`. Report the terms whose entry no longer matches the code, with the file and line that disagree.
2. **ADRs.** For each ADR in `docs/adr/`, check that the code still follows it. Name the module that enforces each decision, or the place where it is broken.
3. **Translations.** Compare the keys of `messages/en.json`, `messages/ja.json` and `messages/zh-CN.json`, and list keys missing from a locale or present only in one. List values in `ja.json` or `zh-CN.json` that are identical to English and are not names or codes.
4. **Dependencies.** Run `npm audit` with and without `--omit=dev` and report every high or critical advisory, which package brings it in, and whether a fix exists that does not need a major-version upgrade. Run `npm outdated` and report packages more than one major version behind.
5. **Dead code.** Run `npx knip` and report its counts by kind. Compare with the previous month's report when the session history has it, and list exports that were added and are unused.
6. **Desktop security.** By reading the source only, check that the packaged app keeps its Electron fuses as `electron-builder.config.cjs` sets them, that windows keep `contextIsolation` and `sandbox` on and `nodeIntegration` off, that every IPC handler in `desktop/` validates its input, and that the update source in `electron-builder.config.cjs` is the one `desktop/updates.mjs` describes. Do not run exploit code or test against live services.
7. **Documented commands.** Check that every `npm run` command named in `README.md` and `CONTRIBUTING.md` exists in `package.json`.
8. **Checks.** In the pinned copy run `npx next typegen && npx tsc --noEmit`, `npm run lint` and `npx vitest run`, and record the results and durations.

Report each finding once, under the step that found it.
