import { validateManifest, type ExtensionManifest } from "@/lib/extensions/manifest";
import { expensesExtension } from "@/lib/extensions/bundled/expenses";
import { nutritionExtension } from "@/lib/extensions/bundled/nutrition";
import { diaryExtension } from "@/lib/extensions/bundled/diary";

/**
 * The extensions this build of Albarque offers. Phase 0 ships Official ones
 * inside the app; the signed index from albarque.com joins this list later.
 * Every package is validated exactly as an outside one would be.
 */
const BUNDLED: unknown[] = [nutritionExtension, expensesExtension, diaryExtension];

let catalog: Map<string, ExtensionManifest> | undefined;

export function extensionCatalog(): Map<string, ExtensionManifest> {
  catalog ??= new Map(BUNDLED.map((entry) => {
    const manifest = validateManifest(entry);
    return [manifest.id, manifest];
  }));
  return catalog;
}

export function catalogExtension(id: string): ExtensionManifest | undefined {
  return extensionCatalog().get(id);
}
