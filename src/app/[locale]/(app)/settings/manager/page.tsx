"use client";
import { PersonalProfileSettings } from "@/components/manager-desk/personal-details";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { AgentPersonalizationFields } from "@/components/manager-desk/bootstrap";
import { useManagerWorkspace } from "@/components/manager-workspace/ManagerWorkspaceProvider";

const START_PAGES = [
  { value: "today", label: "today" },
  { value: "inbox", label: "inbox" },
  { value: "manager", label: "manager" },
  { value: "briefing", label: "updates" }
] as const;

export default function ManagerSettingsPage() {
  const manager = useManagerWorkspace();
  const t = useTranslations("settings.manager");
  const tIntroduction = useTranslations("bootstrap.introduction");
  const tStart = useTranslations("settings.manager.startPage");
  const [startState, setStartState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const savedDestination = manager.workspace?.startupDestination;
  const destination = savedDestination === "last_visited" ? "manager" : savedDestination ?? "inbox";

  async function saveStart(value: string) {
    const nextPage = START_PAGES.find(page => page.value === value);
    if (!nextPage) return;
    setStartState("saving");
    try {
      await manager.patchWorkspaceSettings({ startupDestination: nextPage.value });
      setStartState("saved");
    } catch {
      setStartState("error");
    }
  }

  return (
    <div className="om-manager-settings">
      <header>
        <h2 className="om-section-title">{t("title")}</h2>
        <p className="om-hint">{t("description")}</p>
      </header>

      <section className="om-card">
        <PersonalProfileSettings key={manager.userId} value={manager.bootstrapAnswers.personalProfile} onSave={value => manager.patchWorkspaceSettings({ bootstrapAnswers: { ...manager.bootstrapAnswers, personalProfile: value } })} />
      </section>

      <section className="om-card">
        <AgentPersonalizationFields answers={manager.bootstrapAnswers} onChange={manager.updateAgentPersonalization} />
      </section>

      <section className="om-card om-settings-form-section" aria-labelledby="manager-start-page">
        <div>
          <h3 className="om-section-title" id="manager-start-page">{tStart("heading")}</h3>
          <p className="om-hint" id="manager-start-description">{tStart("description")}</p>
        </div>
        <label className="om-field">
          <span className="om-label">{tStart("openTo")}</span>
          <select
            className="om-input"
            aria-describedby="manager-start-description"
            disabled={startState === "saving"}
            value={destination}
            onChange={event => void saveStart(event.target.value)}
          >
            {START_PAGES.map(page => <option key={page.value} value={page.value}>{tStart("options." + page.label)}</option>)}
          </select>
        </label>
        {startState === "error" ? <p className="om-hint" role="alert">{tStart("errors.save")}</p> : null}
        <p className="om-hint" role="status">
          {startState === "saving" ? tStart("saving") : startState === "saved" ? tStart("saved") : ""}
        </p>
      </section>

      <button type="button" className="om-button om-button-secondary om-manager-replay" onClick={manager.showIntroduction}>{tIntroduction("replay")}</button>
    </div>
  );
}
