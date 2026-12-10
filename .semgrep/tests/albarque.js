// Examples for the rules in .semgrep/albarque.yml, checked by
// `semgrep --test --config .semgrep/albarque.yml .semgrep/tests/`.
// "ruleid" marks a line the rule must report; "ok" a line it must not.
// This file is never run, and .semgrepignore keeps it out of normal scans.
/* eslint-disable */
const { shell } = require("electron");

function literal() {
  // ok: albarque-electron-open-external-unchecked
  shell.openExternal("https://albarque.com/help");
}

function unguarded(url) {
  // ruleid: albarque-electron-open-external-unchecked
  shell.openExternal(url);
}

function checksAnotherValue(url, otherUrl) {
  if (isSafeExternalUrl(otherUrl)) {
    // ruleid: albarque-electron-open-external-unchecked
    shell.openExternal(url);
  }
}

function negatedGuard(url) {
  if (!isSafeExternalUrl(url)) {
    // ruleid: albarque-electron-open-external-unchecked
    shell.openExternal(url);
  }
}

function wrongProtocol(url) {
  if (url.protocol === "file:") {
    // ruleid: albarque-electron-open-external-unchecked
    shell.openExternal(url);
  }
}

function reviewed(url) {
  if (linkTarget(url) === "external") {
    // Reviewed: linkTarget() allows only http(s) and mailto.
    // ok: albarque-electron-open-external-unchecked
    shell.openExternal(url); // nosemgrep: albarque-electron-open-external-unchecked
  }
}
