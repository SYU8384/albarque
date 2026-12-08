"use client";

import {
  Mail, Users, Sun,
  CalendarDays, FolderKanban, BookOpen, MessageSquareText, Settings as SettingsIcon
} from "lucide-react";
import { AlbatrossIcon } from "@/components/primitives/AlbatrossIcon";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";

import { localizedCopy } from "@/lib/preferences";
import { inboxNeedsActionHref } from "@/lib/inbox-query";
import { setSidebarInboxSlot } from "./sidebar-inbox-slot";

type NavigationSectionsProps = {
  active: string;
  collapsed?: boolean;
  counts?: Partial<Record<string, number>>;
  onPrefetch?: (id: string) => void;
  onSelect: (id: string) => void;
  /** Leaves room under Inbox for its mail status and category list. */
  inboxSlot?: boolean;
};

export function NavigationSections({
  active,
  collapsed = false,
  counts,
  onPrefetch,
  onSelect,
  inboxSlot = false
}: NavigationSectionsProps) {
  const t = useTranslations("nav");
  const locale = useLocale();
  const NAV: { id: string; label: string; icon: ReactNode; badge?: number }[] = [
    { id: "today", label: t("today"), icon: <Sun size={18} /> },
    { id: "manager", label: t("manager"), icon: <AlbatrossIcon size={18} /> },
    { id: "inbox", label: t("inbox"), icon: <Mail size={18} /> },
    { id: "projects", label: t("projects"), icon: <FolderKanban size={18} /> },
    { id: "calendar", label: t("calendar"), icon: <CalendarDays size={18} /> },
    { id: "relationships", label: t("relationships"), icon: <Users size={18} /> },
    { id: "knowledge", label: t("knowledge"), icon: <BookOpen size={18} /> },
    { id: "feedback", label: t("feedback"), icon: <MessageSquareText size={18} /> }
  ];

  return (
    <>
      <div className="om-sidebar-kicker">{t("workspace")}</div>
      <nav className="om-sidebar-section" aria-label="Primary workspace functions">
        {NAV.map((item) => {
          const isToday = item.id === "today";
          const badge = isToday && active === "today" ? 0 : counts?.[item.id] ?? item.badge;
          const unreadToday = isToday && badge ? localizedCopy(
            locale,
            badge === 1 ? "1 unread item" : `${badge} unread items`,
            `${badge} 项未读`,
            `未読 ${badge} 件`,
          ) : undefined;
          const needsAction = item.id === "inbox" && badge ? localizedCopy(
            locale,
            `View Needs Action (${badge})`,
            `查看待处理邮件（${badge}）`,
            `対応が必要なメールを表示（${badge} 件）`,
          ) : undefined;
          const accessibleLabel = unreadToday ? `${item.label} · ${unreadToday}` : collapsed ? item.label : undefined;
          const navButton = (
            <button
              key={item.id}
              type="button"
              className="om-nav-item"
              title={collapsed ? accessibleLabel : undefined}
              data-guide-nav={item.id}
              data-utility={item.id === "feedback" ? "true" : undefined}
              aria-label={accessibleLabel}
              aria-current={active === item.id ? "page" : undefined}
              onFocus={() => onPrefetch?.(item.id)}
              onPointerEnter={() => onPrefetch?.(item.id)}
              onClick={() => onSelect(item.id)}
            >
              <span className="om-nav-item-icon" aria-hidden="true">{item.icon}</span>
              <span className="om-nav-item-label">{item.label}</span>
              {badge && !needsAction ? (
                <span className={isToday ? "om-nav-item-count om-nav-today-count" : "om-nav-item-count"}>
                  {badge}
                </span>
              ) : null}
            </button>
          );
          const slot = item.id === "inbox" && inboxSlot
            ? <div key="inbox-folders" ref={setSidebarInboxSlot} className="om-sidebar-inbox-folders" />
            : null;
          if (!needsAction) return slot ? [navButton, slot] : navButton;
          return [
            <div key={item.id} className="om-nav-inbox">
              {navButton}
              {/* Load the explicit Inbox URL so the persistent Inbox initializes with this scope. */}
              <a
                className="om-nav-item-count om-nav-inbox-badge"
                href={inboxNeedsActionHref}
                aria-label={needsAction}
                title={needsAction}
              >
                {badge}
              </a>
            </div>,
            slot
          ];
        })}
      </nav>
      <div className="om-sidebar-kicker">{t("settingsSection")}</div>
      <div className="om-sidebar-section">
        <button
          type="button"
          className="om-nav-item"
          aria-label={collapsed ? t("settings") : undefined}
          aria-current={active.startsWith("settings-") ? "page" : undefined}
          onFocus={() => onPrefetch?.("settings-account")}
          onPointerEnter={() => onPrefetch?.("settings-account")}
          onClick={() => onSelect("settings-account")}
        >
          <span className="om-nav-item-icon"><SettingsIcon size={18} /></span>
          <span className="om-nav-item-label">{t("settings")}</span>
        </button>
      </div>
    </>
  );
}

export function Sidebar(props: NavigationSectionsProps) {
  const t = useTranslations("nav");
  return (
    <aside className="om-sidebar" data-collapsed={props.collapsed ? "true" : "false"} aria-label={t("workspace")}>
      <NavigationSections {...props} inboxSlot={props.active === "inbox" && !props.collapsed} />
    </aside>
  );
}
