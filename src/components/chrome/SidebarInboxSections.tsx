"use client";

import { useEffect, useRef, useState } from "react";
import { onChange } from "@/lib/change-events";
import { navigateClient } from "@/lib/client-navigation";
import { useProductTransport } from "@/lib/product-transport/context";
import type { EmailLabelWithCounts, InboxViewCounts } from "@/lib/types";
import { getCachedInboxLabels, warmInboxLabels } from "../manager-workspace/inbox-cache";
import { InboxFolderNav } from "../manager-workspace/inbox/inbox-folder-nav";
import { ProviderFolderNav } from "../manager-workspace/inbox/provider-folder-nav";
import { folderSearchQuery } from "@/lib/mail-folders-client";
import { readInboxChipSelections, saveInboxChipSelections } from "../manager-workspace/inbox/inbox-startup";
import { getInboxOnlyView, requestInboxSelection, setInboxOnlyView, useInboxOnlyView, useSidebarMailbox } from "./sidebar-inbox-slot";
import { SidebarMailboxes } from "./SidebarMailboxes";

/** The href that opens the Inbox on a mail status and category selection. */
export function inboxSelectionHref(statuses: string[], categories: string[]) {
  const params = new URLSearchParams();
  for (const status of statuses) {
    if (status.startsWith("!")) params.append("excludeWorkflow", status.slice(1));
    else params.append("workflow", status);
  }
  for (const category of categories) params.append("category", category);
  const query = params.toString();
  return query ? `/inbox?${query}` : "/inbox";
}

/**
 * Mail status and categories in the sidebar while the Inbox page is not showing its own list.
 * Picking one opens the Inbox on it.
 */
export function SidebarInboxSections({ userId, counts, unreadCounts }: {
  userId: string;
  counts: InboxViewCounts | null;
  unreadCounts: InboxViewCounts | null;
}) {
  const transport = useProductTransport();
  // While the Inbox page shows another mailbox (Sent, Trash…), a pick goes back to the Inbox by address.
  const otherMailbox = Boolean(useSidebarMailbox());
  const [labels, setLabels] = useState<EmailLabelWithCounts[]>(() => getCachedInboxLabels(userId) ?? []);

  useEffect(() => {
    let live = true;
    const refresh = () => {
      const cached = getCachedInboxLabels(userId);
      if (cached) setLabels(cached);
      void warmInboxLabels(transport, userId).then(next => { if (live) setLabels(next); }).catch(() => undefined);
    };
    refresh();
    const stopMailChanges = onChange("emailConversation", refresh);
    return () => { live = false; stopMailChanges(); };
  }, [transport, userId]);

  // The Inbox's picks before the last click, for the double-click that follows it.
  const beforeLastClick = useRef<{ at: number; statuses: string[]; categories: string[] } | null>(null);

  function open(statuses: string[], categories: string[]) {
    const saved = readInboxChipSelections(userId, "");
    beforeLastClick.current = { at: Date.now(), statuses: saved?.statuses ?? [], categories: saved?.categories ?? [] };
    saveInboxChipSelections(userId, "", statuses, categories);
    // A loaded Inbox takes the selection and writes it to the address itself.
    if (otherMailbox) navigateClient(inboxSelectionHref(statuses, categories));
    else navigateClient(requestInboxSelection({ statuses, categories }) ? "/inbox" : inboxSelectionHref(statuses, categories));
  }

  // Off the Inbox page the list shows no picks, so "only this" remembers the Inbox's own.
  const onlyView = useInboxOnlyView();
  function showOnly(category: string) {
    // A double-click's first click already saved the category; the picks before it are the ones to keep.
    const recent = beforeLastClick.current && Date.now() - beforeLastClick.current.at < 1000 ? beforeLastClick.current : null;
    const saved = recent ?? readInboxChipSelections(userId, "");
    setInboxOnlyView({ category, before: getInboxOnlyView()?.before ?? { statuses: saved?.statuses ?? [], categories: saved?.categories ?? [] } });
    open([], [category]);
  }

  function back() {
    const view = getInboxOnlyView();
    if (!view) return;
    setInboxOnlyView(null);
    open(view.before.statuses, view.before.categories);
  }

  function openFolder(folderId: string | null) {
    if (!folderId) return;
    const q = folderSearchQuery(folderId);
    saveInboxChipSelections(userId, "", [], []);
    if (otherMailbox) navigateClient(`/inbox?q=${encodeURIComponent(q)}`);
    else navigateClient(requestInboxSelection({ statuses: [], categories: [], q }) ? "/inbox" : `/inbox?q=${encodeURIComponent(q)}`);
  }

  function manage(category?: string) {
    navigateClient(category ? `/inbox?manage=categories&manageCategory=${encodeURIComponent(category)}` : "/inbox?manage=categories");
  }

  return <>
  <InboxFolderNav
    statuses={[]}
    categories={[]}
    labels={labels}
    counts={unreadCounts}
    openCounts={counts}
    onStatuses={next => open(next, [])}
    onCategories={next => open([], next)}
    onIntent={() => undefined}
    onManage={() => manage()}
    onCreate={() => manage("new")}
    onlyCategory={onlyView?.category ?? null}
    onOnly={showOnly}
    onBack={back}
  />
  <SidebarMailboxes spamUnread={unreadCounts?.spam} />
  <ProviderFolderNav activeFolderId={null} onPick={openFolder} />
  </>;
}
