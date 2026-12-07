import { describe, expect, it } from "vitest";
import { resolveOpenClawSessionKeyForTest } from "./agent-runtime";
import {
  defaultEmailBriefingSettings,
  nextRoutineRunAt,
  normalizeEmailBriefingSettings
} from "./manager-routines";
import { initialWorkspace } from "./sample-workspace";

describe("Manager conversation and routine contracts", () => {
  it("keeps each Manager conversation in its own OpenClaw session", () => {
    expect(resolveOpenClawSessionKeyForTest({
      mode: "chat",
      userMessage: "Plan my week",
      conversationId: "conversation-123",
      workspaceSnapshot: initialWorkspace
    }, { userId: "user-123" })).toBe("user:user-123:chat:conversation-123");
  });

  it("keeps legacy chat callers on the existing session key", () => {
    expect(resolveOpenClawSessionKeyForTest({
      mode: "chat",
      userMessage: "Plan my week",
      workspaceSnapshot: initialWorkspace
    }, { userId: "user-123" })).toBe("user:user-123:chat");
  });

  it("normalizes untrusted briefing settings to a safe, concrete default", () => {
    expect(normalizeEmailBriefingSettings({ localTime: "not-a-time", timeZone: "not/a-zone", detail: "detailed" })).toEqual({
      ...defaultEmailBriefingSettings,
      detail: "detailed"
    });
  });

  it("defaults the briefing language to the workspace default and keeps explicit locales", () => {
    expect(normalizeEmailBriefingSettings({}).language).toBe("default");
    expect(normalizeEmailBriefingSettings({ language: "zh-CN" }).language).toBe("zh-CN");
    expect(normalizeEmailBriefingSettings({ language: "fr" }).language).toBe("default");
  });

  it("calculates a weekday run in the configured IANA timezone", () => {
    const next = nextRoutineRunAt({ ...defaultEmailBriefingSettings, timeZone: "Asia/Tokyo", localTime: "08:30" }, new Date("2026-08-07T23:45:00.000Z"));
    const formatted = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Tokyo", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(next));
    expect(formatted).toContain("08:30");
    expect(formatted).not.toContain("Sat");
    expect(formatted).not.toContain("Sun");
  });
});


import { preferredManagerBriefing, type ManagerRoutine } from "./manager-routines";
describe("direct Briefing tab selection", () => {
  const routine = (id: string, lastRunAt?: string, deletedAt?: string): ManagerRoutine => ({ id, title: id, kind: "email_briefing", status: "paused", settings: defaultEmailBriefingSettings, description: "", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", lastRunAt, deletedAt });
  it("opens the latest generated report directly even when its schedule is paused", () => {
    const older=routine("older","2026-11-02T00:00:00Z"), latest=routine("latest","2026-11-03T00:00:00Z");
    expect(preferredManagerBriefing([older,latest])?.id).toBe("latest");
    expect(preferredManagerBriefing([latest,older],"older")?.id).toBe("older");
  });
  it("retains deleted report history and never sorts missing/invalid dates ahead of a report", () => {
    const history=routine("history","2026-11-02T00:00:00Z","2026-11-03T00:00:00Z");
    expect(preferredManagerBriefing([routine("invalid","invalid"),routine("empty"),history])?.id).toBe("history");
    expect(preferredManagerBriefing([])).toBeUndefined();
  });
});
