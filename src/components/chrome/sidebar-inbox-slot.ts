"use client";

import { useSyncExternalStore } from "react";

/**
 * The place in the desktop sidebar, under Inbox, where the Inbox shows its mail status and
 * category list. The sidebar owns the element; the Inbox renders into it while it is on screen.
 */
let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();

export function setSidebarInboxSlot(element: HTMLElement | null) {
  if (slot === element) return;
  slot = element;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const media = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(min-width: 1024px)") : null;
  media?.addEventListener("change", listener);
  return () => {
    listeners.delete(listener);
    media?.removeEventListener("change", listener);
  };
}

function snapshot() {
  // The sidebar is hidden below the desktop breakpoint, so the slot only counts when it shows.
  if (!slot || typeof window.matchMedia !== "function") return slot;
  return window.matchMedia("(min-width: 1024px)").matches ? slot : null;
}

/** The sidebar's Inbox slot while it is visible, or null when the Inbox should keep its own controls. */
export function useSidebarInboxSlot() {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}
