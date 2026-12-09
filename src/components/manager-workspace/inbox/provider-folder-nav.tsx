"use client";

import { useId, useState, type DragEvent } from "react";
import { ChevronDown, Eye, EyeOff, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { setFolderHidden, setSidebarSectionOpen, useHiddenFolders, useSidebarSectionOpen } from "@/components/chrome/sidebar-inbox-slot";
import { folderPath, useMailFolders, type MailFolderSummary } from "@/lib/mail-folders-client";
import { draggedMessageIds, INBOX_MESSAGE_DRAG_TYPE } from "./inbox-folder-nav";

type TreeRow = { key: string; depth: number; label: string; folder?: MailFolderSummary };

/**
 * One account's folders as a tree: each folder under its parent, indented by depth. A parent the
 * mailbox can't open (an IMAP \Noselect folder, or a Gmail label path with no label of its own)
 * still shows, as a plain heading.
 */
export function folderTreeRows(folders: MailFolderSummary[]): TreeRow[] {
  const byPath = new Map(folders.map(folder => [folderPath(folder), folder]));
  const rows: TreeRow[] = [];
  const shown = new Set<string>();
  for (const path of [...byPath.keys()].sort((a, b) => a.localeCompare(b))) {
    const parts = path.split("/").filter(Boolean);
    for (let depth = 0; depth < parts.length; depth++) {
      const prefix = parts.slice(0, depth + 1).join("/");
      if (shown.has(prefix)) continue;
      shown.add(prefix);
      const folder = byPath.get(prefix) ?? (depth === parts.length - 1 ? byPath.get(path) : undefined);
      rows.push({ key: folder?.id ?? `path:${prefix}`, depth, label: parts[depth]!, folder });
    }
  }
  return rows;
}

/**
 * Whether a folder is hidden from the sidebar: hidden itself, or inside a hidden folder of the
 * same account.
 */
export function isFolderHidden(folder: MailFolderSummary, folders: MailFolderSummary[], hidden: ReadonlySet<string>) {
  if (hidden.has(folder.id)) return true;
  const path = folderPath(folder);
  return folders.some(other => hidden.has(other.id) && other.accountId === folder.accountId && path.startsWith(`${folderPath(other)}/`));
}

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
  const allFolders = useMailFolders();
  const open = useSidebarSectionOpen("folders");
  const hidden = useHiddenFolders();
  const [showHidden, setShowHidden] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const idPrefix = useId();
  if (!allFolders.length) return null;
  // The open folder stays listed even when hidden, so the selection is never invisible.
  const folders = allFolders.filter(folder => folder.id === activeFolderId || !isFolderHidden(folder, allFolders, hidden));
  const hiddenFolders = allFolders.filter(folder => hidden.has(folder.id));
  const accounts = [...new Set(folders.map(folder => folder.accountEmail))];

  function entry(row: TreeRow) {
    const folder = row.folder;
    // The marker carries the indent, so the row keeps the sidebar's own padding.
    const indent = row.depth ? { marginInlineStart: `${row.depth * 12}px` } : undefined;
    if (!folder) return <p key={row.key} className="om-inbox-folder om-provider-folder-parent">
      <span className="om-inbox-folder-marker" aria-hidden="true" style={indent} />
      <span className="om-inbox-folder-name">{row.label}</span>
    </p>;
    const active = folder.id === activeFolderId;
    return <div key={folder.id} className="om-inbox-folder-row">
    <button type="button"
      className={"om-inbox-folder" + (active ? " is-included" : "") + (dropTarget === folder.id ? " is-drop-target" : "")}
      aria-pressed={active}
      aria-label={folder.unread ? copy("providerFolderUnread", { name: folderPath(folder), count: folder.unread }) : folderPath(folder)}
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
      <span className="om-inbox-folder-marker" aria-hidden="true" style={indent}>{active ? "•" : ""}</span>
      <span className="om-inbox-folder-name">{row.label}</span>
      {folder.unread ? <span className="om-inbox-folder-count" aria-hidden="true">{folder.unread}</span> : null}
    </button>
    <button type="button" className="om-icon-button om-inbox-folder-pin om-provider-folder-hide"
      aria-label={copy("hideFolder", { name: folderPath(folder) })} title={copy("hideFolder", { name: folderPath(folder) })}
      onClick={() => setFolderHidden(folder.id, true)}>
      <EyeOff size={13} aria-hidden="true" />
    </button>
    </div>;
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
            {folderTreeRows(folders.filter(folder => folder.accountEmail === account)).map(entry)}
          </div>
          : folderTreeRows(folders.filter(folder => folder.accountEmail === account)).map(entry))}
        {hiddenFolders.length ? <>
          <button type="button" className="om-inbox-folder-more" aria-expanded={showHidden} aria-controls={`${idPrefix}-hidden`}
            onClick={() => setShowHidden(current => !current)}>
            {copy("hiddenFolders", { count: hiddenFolders.length })}
          </button>
          <div id={`${idPrefix}-hidden`} className="om-inbox-folder-list om-provider-folders-hidden" hidden={!showHidden}>
            {hiddenFolders.map(folder => <div key={folder.id} className="om-inbox-folder-row">
              <p className="om-inbox-folder om-provider-folder-parent">
                <span className="om-inbox-folder-marker" aria-hidden="true" />
                <span className="om-inbox-folder-name" title={accounts.length > 1 ? folder.accountEmail : undefined}>{folderPath(folder)}</span>
              </p>
              <button type="button" className="om-icon-button om-inbox-folder-pin is-pinned"
                aria-label={copy("showFolder", { name: folderPath(folder) })} title={copy("showFolder", { name: folderPath(folder) })}
                onClick={() => setFolderHidden(folder.id, false)}>
                <Eye size={13} aria-hidden="true" />
              </button>
            </div>)}
          </div>
        </> : null}
      </div>
    </div>
  </div>;
}

/**
 * Folder picking where the sidebar isn't shown (phones): a list of every folder by its path.
 */
export function ProviderFolderSelect({ activeFolderId, onPick }: {
  activeFolderId: string | null;
  onPick: (folderId: string | null) => void;
}) {
  const copy = useTranslations("inboxFilters");
  const folders = useMailFolders();
  if (!folders.length) return null;
  const accounts = [...new Set(folders.map(folder => folder.accountEmail))];
  const option = (folder: MailFolderSummary) => <option key={folder.id} value={folder.id}>
    {folderPath(folder)}{folder.unread ? ` (${folder.unread})` : ""}
  </option>;
  return <label className="om-provider-folder-select">
    <span>{copy("folders")}</span>
    <select value={activeFolderId ?? ""} onChange={event => onPick(event.target.value || null)}>
      <option value="">{copy("allFolders")}</option>
      {accounts.length > 1
        ? accounts.map(account => <optgroup key={account} label={account}>{folders.filter(folder => folder.accountEmail === account).map(option)}</optgroup>)
        : folders.map(option)}
    </select>
  </label>;
}
