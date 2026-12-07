/**
 * Runs once when the server starts. In local mode it opens the database here,
 * outside any request, so the first page does not wait on migrations and no
 * page render awaits the PGlite instance itself: in development React keeps a
 * copy of awaited values, and that one reaches PGlite's WebAssembly memory.
 *
 * In the desktop app it then starts the background work (sync, scheduled
 * sends, triage and the rest) that a host process runs for the hosted app.
 */
export async function register() {
  // This exact form lets the edge build drop the Node-only import.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.ALBARQUE_DATABASE !== "local") return;
    const { getLocalDatabase } = await import("@/lib/server/local-db/database");
    await getLocalDatabase();
    if (process.env.ALBARQUE_DESKTOP !== "1") return;
    // The user's AI provider key, before any background work needs it.
    const { loadLocalAiProvider } = await import("@/lib/server/local-ai");
    await loadLocalAiProvider().catch(() => console.info("[desktop] ai-provider=unavailable"));
    // Today's model list and prices from models.dev, in the background.
    const { ensureAiCatalog } = await import("@/lib/server/ai-catalog-refresh");
    void ensureAiCatalog();
    // The browser development server turns background work off by default
    // (scripts/dev-web.mjs), so a copy of real mail never syncs or sends by itself.
    if (process.env.ALBARQUE_BACKGROUND === "off") return;
    const { startDesktopBackgroundOnce } = await import("@/lib/server/background-drain/desktop");
    await startDesktopBackgroundOnce();
  }
}
