"use client";

import { useId, useState, type DragEvent } from "react";
import { ChevronDown, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { setSidebarSectionOpen, useSidebarSectionOpen } from "@/components/chrome/sidebar-inbox-slot";
import { useMailFolders, type MailFolderSummary } from "@/lib/mail-folders-client";
import { draggedMessageIds, INBOX_MESSAGE_DRAG_TYPE } from "./inbox-folder-nav";

/**
 * The mailbox's own folders (IMAP, Outlook) and Gmail labels in the sidebar. Picking one lists the
 * mail filed there, whatever its mail status. Dropping Inbox rows on one moves them there.
 * Hidden while no connected account has any.
 */
export function ProviderFolderNav({ activeFolderId, onPick, onDropMessages }: {
  activeFolderId: string | null;
  onPick: (folderId: string | null) => void;
  onDropMessages?: (folder: MailFolderSummary, messageIds: string[]) => void;
}) {
  const copy = useTranslations("inboxFilters");
  const folders = useMailFolders();
  const open = useSidebarSectionOpen("folders");
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const idPrefix = useId();
  if (!folders.length) return null;
  const accounts = [...new Set(folders.map(folder => folder.accountEmail))];

  function entry(folder: MailFolderSummary) {
    const active = folder.id === activeFolderId;
    return <button type="button" key={folder.id}
      className={"om-inbox-folder" + (active ? " is-included" : "") + (dropTarget === folder.id ? " is-drop-target" : "")}
      aria-pressed={active}
      title={onDropMessages ? copy("providerFolderHint") : undefined}
      onClick={() => onPick(active ? null : folder.id)}
      onDragOver={onDropMessages ? (event: DragEvent) => {
        if (!Array.from(event.dataTransfer.types).includes(INBOX_MESSAGE_DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDropTarget(folder.id);
      } : undefined}
      onDragLeave={onDropMessages ? () => setDropTarget(current => current === folder.id ? null : current) : undefined}
      onDrop={onDropMessages ? (event: DragEvent) => {
        const ids = draggedMessageIds(event.dataTransfer);
        setDropTarget(null);
        if (!ids.length) return;
        event.preventDefault();
        onDropMessages(folder, ids);
      } : undefined}>
      <span className="om-inbox-folder-marker" aria-hidden="true">{active ? "•" : ""}</span>
      <span className="om-inbox-folder-name">{folder.name}</span>
    </button>;
  }

  return <div className="om-inbox-folders om-provider-folders">
    <div role="group" aria-labelledby={`${idPrefix}-heading`} className="om-inbox-folder-group" data-open={open}>
      <div className="om-inbox-folder-heading">
        <button type="button" className="om-inbox-folder-toggle" aria-expanded={open} aria-controls={`${idPrefix}-list`}
          onClick={() => setSidebarSectionOpen("folders", !open)}>
          <ChevronDown size={13} aria-hidden="true" className="om-inbox-folder-chevron" />
          <span id={`${idPrefix}-heading`}>{copy("folders")}</span>
        </button>
        {activeFolderId ? <button type="button" className="om-icon-button om-inbox-folder-action" aria-label={`${copy("resetFilter")}: ${copy("folders")}`} title={copy("resetFilter")} onClick={() => onPick(null)}>
          <RotateCcw size={13} aria-hidden="true" />
        </button> : null}
      </div>
      <div id={`${idPrefix}-list`} className="om-inbox-folder-list" hidden={!open}>
        {accounts.map(account => accounts.length > 1
          ? <div key={account} role="group" aria-label={account} className="om-provider-folder-account">
            <p className="om-provider-folder-account-name" title={account}>{account}</p>
            {folders.filter(folder => folder.accountEmail === account).map(entry)}
          </div>
          : folders.filter(folder => folder.accountEmail === account).map(entry))}
      </div>
    </div>
  </div>;
}
