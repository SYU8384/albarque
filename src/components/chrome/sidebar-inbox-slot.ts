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

/**
 * Whether the Inbox page is showing its own mail status and category list in the slot. While it
 * is not, the sidebar shows a list of its own that opens the Inbox.
 */
let claimed = false;
const claimListeners = new Set<() => void>();

export function setSidebarInboxClaimed(next: boolean) {
  if (claimed === next) return;
  claimed = next;
  for (const listener of claimListeners) listener();
}

export function useSidebarInboxClaimed() {
  return useSyncExternalStore(listener => {
    claimListeners.add(listener);
    return () => { claimListeners.delete(listener); };
  }, () => claimed, () => false);
}

/**
 * A mail status and category selection picked in the sidebar outside the Inbox page. `q`, when
 * present, replaces the Inbox search too (a mailbox folder is opened as a search).
 */
export type InboxSelectionRequest = { statuses: string[]; categories: string[]; q?: string };
const selectionListeners = new Set<(request: InboxSelectionRequest) => void>();

/** Hands a sidebar selection to the Inbox page when it is already loaded. Returns whether one took it. */
export function requestInboxSelection(request: InboxSelectionRequest) {
  for (const listener of selectionListeners) listener(request);
  return selectionListeners.size > 0;
}

export function onInboxSelectionRequest(listener: (request: InboxSelectionRequest) => void) {
  selectionListeners.add(listener);
  return () => { selectionListeners.delete(listener); };
}

/** Open or closed sidebar sections, remembered on this device. */
const SECTIONS_KEY = "albarque.sidebar.closedSections";
const sectionListeners = new Set<() => void>();
let closedSections: string | null = null;

function readClosedSections() {
  if (closedSections !== null) return closedSections;
  try {
    closedSections = window.localStorage.getItem(SECTIONS_KEY) ?? "";
  } catch {
    closedSections = "";
  }
  return closedSections;
}

export function setSidebarSectionOpen(section: string, open: boolean) {
  const current = new Set(readClosedSections().split(",").filter(Boolean));
  if (open) current.delete(section); else current.add(section);
  closedSections = Array.from(current).sort().join(",");
  try {
    window.localStorage.setItem(SECTIONS_KEY, closedSections);
  } catch {
    // Still applies for this session.
  }
  for (const listener of sectionListeners) listener();
}

/** Whether a collapsible sidebar section is open. Sections start open. */
export function useSidebarSectionOpen(section: string) {
  const closed = useSyncExternalStore(listener => {
    sectionListeners.add(listener);
    return () => { sectionListeners.delete(listener); };
  }, readClosedSections, () => "");
  return !closed.split(",").includes(section);
}
