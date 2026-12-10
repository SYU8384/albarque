import { describe, expect, it } from "vitest";
import { normalizePersonalProfile, personalProfileContext, westernZodiac } from "./personal-profile";
import { normalizeBootstrapAnswers } from "./workspace";
import { buildSystemPrompt, fallbackBootstrapMutations } from "./agent-policy";
import { initialWorkspace } from "./sample-workspace";
import { emptyBootstrapAnswers } from "@/components/manager-desk/shared";
import { buildWorkspaceFromRows, workspaceSettingsFromWorkspace } from "./server/workspace-store";
const profile = normalizePersonalProfile({ preferredName: "Alex", about: "Teacher who enjoys football", birthdayMonth: 9, birthdayDay: 10, mbti: "infj", friendlyTeasing: true });
const answers = { ...emptyBootstrapAnswers, agentName: "Sora", personalProfile: profile, introductionStatus: "pending" as const };
describe("personal onboarding memory", () => {
    it("bounds and validates untrusted profile fields without inventing details", () => {
        expect(normalizePersonalProfile({ preferredName: " x ", about: "x".repeat(900), birthdayMonth: 2, birthdayDay: 30, mbti: "random", friendlyTeasing: "true" })).toMatchObject({ preferredName: "x", birthdayDay: null, mbti: "", friendlyTeasing: false });
        expect(normalizePersonalProfile({ about: "x".repeat(900) }).about).toHaveLength(600);
        expect(normalizePersonalProfile(null).birthdayMonth).toBeNull();
        expect(normalizePersonalProfile({ birthdayDay: 31 })).toMatchObject({ birthdayMonth: null, birthdayDay: 31 });
        expect(normalizePersonalProfile({ birthdayDay: 32 }).birthdayDay).toBeNull();
    });
    it.each([[1, 19, "Capricorn"], [1, 20, "Aquarius"], [2, 29, "Pisces"], [9, 10, "Virgo"], [12, 22, "Capricorn"]])("derives the Western sign for %s/%s", (month, day, sign) => {
        expect(westernZodiac(normalizePersonalProfile({ birthdayMonth: month, birthdayDay: day }))).toBe(sign);
    });
    it("round-trips personal details and guide status through owner settings", () => {
        const stored = workspaceSettingsFromWorkspace("owner", { ...initialWorkspace, bootstrapAnswers: answers });
        expect(stored.user_id).toBe("owner");
        const restored = buildWorkspaceFromRows({ settings: stored, connectors: [], emailConnectors: [], noteFolders: [], notes: [], sourceRefs: [], noteSourceRefs: [], sessions: [], sessionItems: [], memoryCandidates: [], memoryFacts: [], pendingMutations: [] } as Parameters<typeof buildWorkspaceFromRows>[0]);
        expect(restored.bootstrapAnswers?.personalProfile).toEqual(profile);
        expect(restored.bootstrapAnswers?.introductionStatus).toBe("pending");
        const foreign = normalizeBootstrapAnswers({ ...emptyBootstrapAnswers });
        expect(foreign.personalProfile).toBeUndefined();
    });
    it("puts the chosen name and volunteered details in canonical memory in all supported languages", () => {
        for (const locale of ["en", "ja", "zh-CN"] as const) {
            const note = fallbackBootstrapMutations({ ...initialWorkspace, bootstrapAnswers: answers }, locale)[0];
            expect(note.bodyMd).toContain("Alba");
            expect(note.bodyMd).not.toContain("Sora");
            expect(note.bodyMd).toContain("Teacher who enjoys football");
            expect(note.bodyMd).toContain("Virgo");
            expect(note.bodyMd).toContain("INFJ");
        }
    });
    it("supplies current saved details in ordinary chat even with no baseline note", () => {
        const prompt = buildSystemPrompt({ ...initialWorkspace, notes: [], bootstrapAnswers: answers });
        expect(prompt).toContain('"preferredName":"Alex"');
        expect(prompt).toContain("profile does not limit scope");
        expect(prompt).toContain("usually make no joke");
        expect(prompt).toContain("Never insert personal details");
    });
    it("honors revoked permission and corrections over stale memory", () => {
        const current = { ...answers, personalProfile: normalizePersonalProfile({ about: "I now enjoy hiking", friendlyTeasing: false }) };
        const prompt = personalProfileContext(current);
        expect(prompt).toContain("I now enjoy hiking");
        expect(prompt).not.toContain("Teacher who enjoys football");
        expect(prompt).toContain("Do not make MBTI or zodiac jokes");
        expect(prompt).toContain("including removed details and revoked teasing permission");
    });
    it("suppresses another stereotype joke after a recent assistant mention", () => {
        expect(personalProfileContext(answers, [{ id: "one", role: "assistant", body: "Your INFJ is showing." }])).toContain("Do not make MBTI or zodiac jokes");
        expect(personalProfileContext(answers, [{ id: "one", role: "user", body: "I am INFJ" }])).toContain("usually make no joke");
    });
});
