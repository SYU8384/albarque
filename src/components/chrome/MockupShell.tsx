"use client";

import { useState, type ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Menu, Moon, Sun, Monitor, Mail, ListChecks, Users, Briefcase, CheckSquare, CalendarDays, Target, BookOpen, Brain, Settings as SettingsIcon, Plus, Send, RotateCcw, Inbox, ShieldCheck } from "lucide-react";
import { AlbatrossIcon } from "@/components/primitives/AlbatrossIcon";
import { usePreferences } from "../../lib/hooks/usePreferences";
import { useToast } from "../primitives/Toast";
import { MobileDrawer } from "./MobileDrawer";

type Section = "chat" | "inbox" | "approvals" | "summaries" | "notes" | "people" | "opportunities" | "tasks" | "calendar" | "plans" | "memory" | "settings-account" | "settings-email" | "settings-runtime" | "settings-appearance" | "settings-danger";

type NavItem = { id: Section; label: string; icon: ReactNode; badge?: number; href: string };
type MockupT = (k: string, v?: Record<string, string | number>) => string;

const NAV_IDS: Section[] = [
  "chat", "inbox", "approvals", "summaries", "people",
  "opportunities", "tasks", "calendar", "plans", "notes", "memory"
];

const NAV_ICONS: Record<Section, ReactNode> = {
  chat: <AlbatrossIcon size={18} />,
  inbox: <Mail size={18} />,
  approvals: <ShieldCheck size={18} />,
  summaries: <ListChecks size={18} />,
  people: <Users size={18} />,
  opportunities: <Briefcase size={18} />,
  tasks: <CheckSquare size={18} />,
  calendar: <CalendarDays size={18} />,
  plans: <Target size={18} />,
  notes: <BookOpen size={18} />,
  memory: <Brain size={18} />,
  "settings-account": <SettingsIcon size={18} />,
  "settings-email": <SettingsIcon size={18} />,
  "settings-runtime": <SettingsIcon size={18} />,
  "settings-appearance": <SettingsIcon size={18} />,
  "settings-danger": <SettingsIcon size={18} />
};

function SectionKicker({ children }: { children: ReactNode }) {
  return <div className="om-sidebar-kicker">{children}</div>;
}

function NavList({ active, onSelect, items, ariaLabel }: { active: Section; onSelect: (s: Section) => void; items: NavItem[]; ariaLabel: string }) {
  return (
    <nav className="om-sidebar-section" aria-label={ariaLabel}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className="om-nav-item"
          aria-current={active === item.id ? "page" : undefined}
          onClick={() => onSelect(item.id)}
        >
          <span className="om-nav-item-icon" aria-hidden="true">{item.icon}</span>
          <span className="om-nav-item-label">{item.label}</span>
          {item.badge ? <span className="om-nav-item-count">{item.badge}</span> : null}
        </button>
      ))}
    </nav>
  );
}

function TopBar({ onMenuClick, onThemeClick, menuLabel, brandLabel, themeAria }: { onMenuClick: () => void; onThemeClick: () => void; menuLabel: string; brandLabel: string; themeAria: string }) {
  const { resolved, theme } = usePreferences();
  return (
    <header className="om-brand-header">
      <button type="button" className="om-icon-button" aria-label={menuLabel} onClick={onMenuClick}>
        <Menu size={20} />
      </button>
      <Link href="/mockups" className="om-brand-mark" aria-label={brandLabel}>
        <span className="om-brand-mark-icon" aria-hidden="true">
          <Image src="/brand/albarque-icon-192.png" alt="" width={28} height={28} priority />
        </span>
        <span>Albarque</span>
      </Link>
      <div className="om-brand-spacer" />
      <div className="om-brand-actions">
        <button
          type="button"
          className="om-icon-button"
          aria-label={themeAria.replace("{theme}", theme)}
          aria-pressed={resolved === "dark"}
          onClick={onThemeClick}
        >
          {resolved === "dark" ? <Moon size={18} /> : <Sun size={18} />}
        </button>
      </div>
    </header>
  );
}

function Drawer({ open, onClose, active, onSelect }: { open: boolean; onClose: () => void; active: Section; onSelect: (s: Section) => void }) {
  const surfaceForDestination: Record<string, Section> = {
    manager: "chat",
    inbox: "inbox",
    review: "approvals",
    work: "tasks",
    opportunities: "opportunities",
    relationships: "people",
    knowledge: "notes",
    "settings-account": "settings-account"
  };
  const activeDestination = Object.entries(surfaceForDestination).find(([, surface]) => surface === active)?.[0] ?? "manager";
  return (
    <MobileDrawer
      open={open}
      onClose={onClose}
      active={activeDestination}
      counts={{ inbox: 3, review: 7, knowledge: 2 }}
      onSelect={(destination) => {
        const surface = surfaceForDestination[destination];
        if (surface) onSelect(surface);
        onClose();
      }}
    />
  );
}

function Sidebar({ active, onSelect, kickerWorkspace, kickerSettings, sidebarAria, navAria, navLabels, settingsLabel }: { active: Section; onSelect: (s: Section) => void; kickerWorkspace: string; kickerSettings: string; sidebarAria: string; navAria: string; navLabels: Record<Section, string>; settingsLabel: string }) {
  const items: NavItem[] = NAV_IDS
    .filter((id) => id !== "settings-account")
    .map((id) => ({ id, icon: NAV_ICONS[id], label: navLabels[id], href: `/mockups?surface=${id}` }));
  return (
    <aside className="om-sidebar" aria-label={sidebarAria}>
      <SectionKicker>{kickerWorkspace}</SectionKicker>
      <NavList active={active} onSelect={onSelect} items={items} ariaLabel={navAria} />
      <SectionKicker>{kickerSettings}</SectionKicker>
      <div className="om-sidebar-section">
        <button type="button" className="om-nav-item" onClick={() => onSelect("settings-account")}>
          <span className="om-nav-item-icon">{NAV_ICONS["settings-account"]}</span>
          <span className="om-nav-item-label">{settingsLabel}</span>
        </button>
      </div>
    </aside>
  );
}

function PageHeader({ eyebrow, title, actions }: { eyebrow: string; title: string; actions?: ReactNode }) {
  return (
    <div className="om-main-header">
      <div>
        <div className="om-main-header-eyebrow">{eyebrow}</div>
        <h1 className="om-main-header-title">{title}</h1>
      </div>
      <div className="om-main-header-spacer" />
      <div className="om-main-header-actions">{actions}</div>
    </div>
  );
}

function EmptyStateExample({ title, description, learnMore }: { title: string; description: string; learnMore: string }) {
  return (
    <div className="om-empty">
      <div className="om-empty-icon" aria-hidden="true"><Inbox size={22} /></div>
      <h2 className="om-empty-title">{title}</h2>
      <p className="om-empty-description">{description}</p>
      <div className="om-empty-actions">
        <button type="button" className="om-button om-button-secondary">{learnMore}</button>
      </div>
    </div>
  );
}

function ChatSurface({ t }: { t: MockupT }) {
  return (
    <div className="om-chat">
      <div className="om-chat-thread" aria-label={t("chat.aria")}>
        <article className="om-chat-message assistant">
          <div className="om-chat-message-role">Mina</div>
          <div className="om-chat-message-body">{t("chat.messages.morning")}</div>
        </article>
        <article className="om-chat-message user">
          <div className="om-chat-message-role">{t("chat.you")}</div>
          <div className="om-chat-message-body">{t("chat.messages.userReply")}</div>
        </article>
        <article className="om-chat-message assistant">
          <div className="om-chat-message-role">Mina</div>
          <div className="om-chat-message-body">{t("chat.messages.drafted")}</div>
        </article>
        <article className="om-chat-message assistant">
          <div className="om-chat-message-role">Mina</div>
          <div className="om-chat-message-body">{t("chat.messages.rotateReminder")}</div>
          <div style={{ display: "flex", gap: "var(--space-2)", marginTop: "var(--space-2)" }}>
            <button type="button" className="om-button om-button-secondary"><RotateCcw size={14} /> {t("chat.messages.startNewSession")}</button>
          </div>
        </article>
      </div>
      <div className="om-chat-composer">
        <textarea className="om-chat-composer-input" placeholder={t("chat.placeholderAskMina")} aria-label={t("chat.composerAria")} rows={1} />
        <button type="button" className="om-chat-composer-send" aria-label={t("chat.sendAria")}>
          <Send size={18} />
        </button>
      </div>
    </div>
  );
}

function InboxSurface({ t }: { t: MockupT }) {
  const drafts = [
    { who: "Stride Partnerships", subject: "Q4 collab interest — 60s hero spot", priority: "high" as const },
    { who: "Lena Park", subject: "Re: podcast slot next Tuesday", priority: "medium" as const },
    { who: "Stripe", subject: "Your monthly payout is ready", priority: "low" as const }
  ];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
      <PageHeader
        eyebrow={t("inbox.eyebrow")}
        title={t("inbox.title", { count: 3 })}
        actions={<button type="button" className="om-button om-button-secondary">{t("inbox.filter")}</button>}
      />
      <div className="om-main-scroll">
        <div className="om-object-list">
          {drafts.map((d) => (
            <div key={d.who} className="om-object-row">
              <div className="om-object-row-body">
                <div className="om-object-row-title">{d.subject}</div>
                <div className="om-object-row-meta">{t("inbox.from", { who: d.who })}</div>
              </div>
              <span className={`om-badge ${d.priority === "high" ? "om-badge-red" : d.priority === "medium" ? "om-badge-amber" : "om-badge-blue"}`}>
                {t(`inbox.priority.${d.priority}`)}
              </span>
              <div className="om-object-row-actions">
                <button type="button" className="om-button om-button-secondary">{t("inbox.open")}</button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function ApprovalsSurface({ t }: { t: MockupT }) {
  return (
    <div>
      <PageHeader eyebrow={t("approvals.eyebrow")} title={t("approvals.title", { count: 7 })} />
      <div className="om-main-scroll">
        <div className="om-approvals-group">
          <div className="om-approvals-group-title">{t("approvals.groupTitleContacts", { count: 1 })}</div>
          <div className="om-card">
            <strong>{t("approvals.createContact", { name: "Stride Partnerships" })}</strong>
            <p className="om-hint">Stride Partnerships · marketing@stride-pitch.example.com</p>
            <div style={{ display: "flex", gap: "var(--space-2)", marginTop: "var(--space-2)" }}>
              <button type="button" className="om-button om-button-primary">{t("approvals.approve")}</button>
              <button type="button" className="om-button om-button-secondary">{t("approvals.revise")}</button>
              <button type="button" className="om-button om-button-quiet">{t("approvals.reject")}</button>
            </div>
          </div>
        </div>
        <div className="om-approvals-group">
          <div className="om-approvals-group-title">{t("approvals.groupTitleOpportunities", { count: 2 })}</div>
          <div className="om-card">
            <strong>{t("approvals.createOpportunity", { name: "Stride Q4 hero spot" })}</strong>
            <p className="om-hint">{t("approvals.linkedTo", { name: "Stride Partnerships", amount: "$24,000", schedule: "deadline Dec 15" })}</p>
            <div style={{ display: "flex", gap: "var(--space-2)", marginTop: "var(--space-2)" }}>
              <button type="button" className="om-button om-button-primary">{t("approvals.approve")}</button>
              <button type="button" className="om-button om-button-secondary">{t("approvals.revise")}</button>
              <button type="button" className="om-button om-button-quiet">{t("approvals.reject")}</button>
            </div>
          </div>
          <div className="om-card">
            <strong>{t("approvals.createOpportunity", { name: "Lena Park podcast guesting" })}</strong>
            <p className="om-hint">{t("approvals.linkedToShort", { name: "Lena Park", amount: "$1,200" })} · scheduled next Tuesday</p>
            <div style={{ display: "flex", gap: "var(--space-2)", marginTop: "var(--space-2)" }}>
              <button type="button" className="om-button om-button-primary">{t("approvals.approve")}</button>
              <button type="button" className="om-button om-button-secondary">{t("approvals.revise")}</button>
              <button type="button" className="om-button om-button-quiet">{t("approvals.reject")}</button>
            </div>
          </div>
        </div>
        <div className="om-approvals-group">
          <div className="om-approvals-group-title">{t("approvals.groupTitlePlans", { count: 1 })}</div>
          <div className="om-card">
            <strong>{t("approvals.createPlan", { name: "Q4 sponsor pipeline" })}</strong>
            <p className="om-hint">Manage partnerships · 4 milestones</p>
            <div style={{ display: "flex", gap: "var(--space-2)", marginTop: "var(--space-2)" }}>
              <button type="button" className="om-button om-button-primary">{t("approvals.approve")}</button>
              <button type="button" className="om-button om-button-secondary">{t("approvals.revise")}</button>
              <button type="button" className="om-button om-button-quiet">{t("approvals.reject")}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function SettingsAccountSurface({ t }: { t: MockupT }) {
  return (
    <div>
      <PageHeader eyebrow={t("settingsAccount.eyebrow")} title={t("settingsAccount.title")} />
      <div className="om-main-scroll" style={{ maxWidth: 640 }}>
        <div className="om-card" style={{ marginBottom: "var(--space-3)" }}>
          <div className="om-field">
            <label className="om-label" htmlFor="mock-email">{t("settingsAccount.emailLabel")}</label>
            <input id="mock-email" className="om-input" defaultValue="linwen@gmail.com" />
          </div>
          <div className="om-field">
            <label className="om-label" htmlFor="mock-display">{t("settingsAccount.displayNameLabel")}</label>
            <input id="mock-display" className="om-input" placeholder={t("settingsAccount.displayNamePlaceholder")} />
          </div>
          <div style={{ display: "flex", gap: "var(--space-2)" }}>
            <button type="button" className="om-button om-button-primary">{t("settingsAccount.saveChanges")}</button>
            <button type="button" className="om-button om-button-secondary">{t("settingsAccount.signOut")}</button>
          </div>
        </div>
        <div className="om-banner om-banner-info">
          {t("settingsAccount.alphaNotice")}
          <button type="button" className="om-button om-button-quiet" style={{ marginLeft: "auto" }}>{t("settingsAccount.requestAccess")}</button>
        </div>
      </div>
    </div>
  );
}

function SettingsAppearanceSurface({ t }: { t: MockupT }) {
  const { theme, setTheme, density, setDensity } = usePreferences();
  return (
    <div>
      <PageHeader eyebrow={t("settingsAppearance.eyebrow")} title={t("settingsAppearance.title")} />
      <div className="om-main-scroll" style={{ maxWidth: 640 }}>
        <div className="om-card" style={{ marginBottom: "var(--space-3)" }}>
          <div className="om-label" style={{ marginBottom: "var(--space-2)" }}>{t("settingsAppearance.themeLabel")}</div>
          <div role="radiogroup" aria-label={t("settingsAppearance.themeRadiogroupAria")} style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "var(--space-2)" }}>
            {(["light", "system", "dark"] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={theme === value}
                className="om-button"
                style={{
                  background: theme === value ? "var(--green-soft)" : "var(--panel)",
                  color: theme === value ? "var(--green)" : "var(--ink)",
                  borderColor: theme === value ? "var(--green)" : "var(--line-strong)"
                }}
                onClick={() => setTheme(value)}
              >
                {value === "light" ? <Sun size={14} /> : value === "dark" ? <Moon size={14} /> : <Monitor size={14} />}
                {value === "light" ? t("settingsAppearance.light") : value === "dark" ? t("settingsAppearance.dark") : t("settingsAppearance.followOs")}
              </button>
            ))}
          </div>
        </div>
        <div className="om-card">
          <div className="om-label" style={{ marginBottom: "var(--space-2)" }}>{t("settingsAppearance.densityLabel")}</div>
          <div role="radiogroup" aria-label={t("settingsAppearance.densityRadiogroupAria")} style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "var(--space-2)" }}>
            {(["comfortable", "compact"] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={density === value}
                className="om-button"
                style={{
                  background: density === value ? "var(--green-soft)" : "var(--panel)",
                  color: density === value ? "var(--green)" : "var(--ink)",
                  borderColor: density === value ? "var(--green)" : "var(--line-strong)"
                }}
                onClick={() => setDensity(value)}
              >
                {value === "comfortable" ? t("settingsAppearance.comfortable") : t("settingsAppearance.compact")}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function SurfaceRouter({ active, t }: { active: Section; t: MockupT }) {
  switch (active) {
    case "chat": return <ChatSurface t={t} />;
    case "inbox": return <InboxSurface t={t} />;
    case "approvals": return <ApprovalsSurface t={t} />;
    case "settings-account": return <SettingsAccountSurface t={t} />;
    case "settings-appearance": return <SettingsAppearanceSurface t={t} />;
    case "settings-email":
    case "settings-runtime":
    case "settings-danger":
      return (
        <div>
          <PageHeader eyebrow={t("settingsPlaceholder.eyebrow")} title={active.replace("settings-", "").replace("-", " ")} />
          <div className="om-main-scroll">
            <div className="om-card-soft">{t("settingsPlaceholder.comingNext")}</div>
          </div>
        </div>
      );
    default:
      return (
        <div>
          <PageHeader eyebrow={t("defaultSurface.eyebrow")} title={active} />
          <div className="om-main-scroll">
            <div className="om-card-soft">
              {t("defaultSurface.placeholder", { surface: active })}
            </div>
          </div>
        </div>
      );
  }
}

export function MockupShell({ initial }: { initial: Section }) {
  const t = useTranslations("mockup");
  const tCommon = useTranslations("common");
  const tApprove = t as unknown as MockupT;
  const [active, setActive] = useState<Section>(initial);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const { setTheme, resolved } = usePreferences();
  const { toast } = useToast();

  const navLabels: Record<Section, string> = {
    chat: t("nav.chat"),
    inbox: t("nav.inbox"),
    approvals: t("nav.approvals"),
    summaries: t("nav.summaries"),
    people: t("nav.people"),
    opportunities: t("nav.opportunities"),
    tasks: t("nav.tasks"),
    calendar: t("nav.calendar"),
    plans: t("nav.plans"),
    notes: t("nav.notes"),
    memory: t("nav.memory"),
    "settings-account": t("nav.settings"),
    "settings-email": t("nav.settings"),
    "settings-runtime": t("nav.settings"),
    "settings-appearance": t("nav.settings"),
    "settings-danger": t("nav.settings")
  };

  const cycleTheme = () => {
    const next = resolved === "dark" ? "light" : "dark";
    setTheme(next);
    toast({ tone: "info", body: t("themeSetTo", { theme: next }) });
  };

  return (
    <div className="om-app-shell">
      <a href="#om-main-content" className="om-skip-link">{t("skipToMain")}</a>
      <TopBar
        onMenuClick={() => setDrawerOpen(true)}
        onThemeClick={cycleTheme}
        menuLabel={tCommon("openMenu")}
        brandLabel={tCommon("brandHome")}
        themeAria={t("topBarThemeAria")}
      />
      <Sidebar
        active={active}
        onSelect={setActive}
        kickerWorkspace={t("kickerWorkspace")}
        kickerSettings={t("kickerSettings")}
        sidebarAria={t("sidebarAria")}
        navAria={t("navAria")}
        navLabels={navLabels}
        settingsLabel={t("nav.settings")}
      />
      <main className="om-main" id="om-main-content" tabIndex={-1}>
        <SurfaceRouter active={active} t={tApprove} />
      </main>
      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        active={active}
        onSelect={setActive}
      />
    </div>
  );
}
