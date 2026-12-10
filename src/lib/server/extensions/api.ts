import { NextResponse } from "next/server";
import type { ExtensionManifest } from "@/lib/extensions/manifest";
import { ExtensionError, type ExtensionInstall } from "./store";
import { extensionState } from "./runtime";

export type ExtensionListing = {
  manifest: ExtensionManifest;
  install: ExtensionInstall | null;
  state: "available" | "ready" | "disabled" | "needs_consent";
};

export function listing(manifest: ExtensionManifest, install: ExtensionInstall | undefined): ExtensionListing {
  return { manifest, install: install ? withoutSecrets(install) : null, state: install ? extensionState(manifest, install) : "available" };
}

/** The page never needs saved statement passwords, even encrypted. */
function withoutSecrets(install: ExtensionInstall): ExtensionInstall {
  const mail = install.settings.mail;
  if (!mail?.pdfPasswords) return install;
  const { pdfPasswords: _secrets, ...rest } = mail;
  void _secrets;
  return { ...install, settings: { ...install.settings, mail: rest } };
}

const STATUS: Record<ExtensionError["code"], number> = {
  not_installed: 404, not_found: 404, needs_consent: 409, disabled: 409, invalid: 400, limit: 409, unavailable: 503,
};

export function extensionErrorResponse(error: unknown) {
  if (error instanceof ExtensionError) {
    return NextResponse.json({ error: error.code, problems: error.problems }, { status: STATUS[error.code] });
  }
  console.error("[extensions]", error instanceof Error ? error.message : "unknown error");
  return NextResponse.json({ error: "unavailable" }, { status: 503 });
}

export const noStore = { headers: { "Cache-Control": "private, no-store" } };
