import { describe, expect, it } from "vitest";
import { eventAlreadyPassed, requestLapse, type RequestExpiryInput } from "./request-expiry";

const now = new Date(2026, 10, 22, 12);
const day = 86_400_000;
const at = (days: number) => new Date(now.getTime() + days * day).toISOString();
const request = (patch: Partial<RequestExpiryInput> = {}): RequestExpiryInput => ({
  subject: "Request", activityAt: at(-20), suggestedAction: "Submit the form.", priority: "medium", flags: [], ...patch,
});

describe("requestLapse", () => {
  it("keeps undated requests however old: only the User or a later email can settle them", () => {
    expect(requestLapse(request({ activityAt: at(-400) }), now)).toBeUndefined();
  });
  it("closes a normal request seven days after its deadline, not before", () => {
    expect(requestLapse(request({ dueAt: at(-6) }), now)).toBeUndefined();
    expect(requestLapse(request({ dueAt: at(-8) }), now)).toMatch(/deadline passed more than 7 days ago/);
  });
  it("gives urgent, high-priority and security mail thirty days", () => {
    expect(requestLapse(request({ dueAt: at(-20), priority: "high" }), now)).toBeUndefined();
    expect(requestLapse(request({ dueAt: at(-20), flags: ["security"] }), now)).toBeUndefined();
    expect(requestLapse(request({ dueAt: at(-20), flags: ["risk"] }), now)).toBeUndefined();
    expect(requestLapse(request({ dueAt: at(-31), priority: "high" }), now)).toMatch(/30 days/);
  });
  it("never closes a pinned message or one with a future deadline", () => {
    expect(requestLapse(request({ dueAt: at(-100), pinned: true }), now)).toBeUndefined();
    expect(requestLapse(request({ dueAt: at(5) }), now)).toBeUndefined();
  });
  it("closes an expired link or code a day after it lapses, even for urgent mail", () => {
    const code = request({ suggestedAction: "Enter the latest code in the verification code screen if you requested it.", priority: "high" });
    expect(requestLapse({ ...code, dueAt: at(-0.5) }, now)).toBeUndefined();
    expect(requestLapse({ ...code, dueAt: at(-2) }, now)).toMatch(/link or code/);
  });
  it("closes preparation for an event whose subject date passed, but only after a day", () => {
    const seminar = request({ subject: "Re: Joint Seminar Nov 7, Slides", activityAt: at(-4), suggestedAction: "Review the slides; prepare feedback for the seminar." });
    expect(requestLapse(seminar, now)).toMatch(/event/);
    expect(requestLapse({ ...seminar, subject: "Re: Joint Seminar Nov 21, Slides" }, now)).toBeUndefined();
    expect(requestLapse({ ...seminar, subject: "Re: Joint Seminar Nov 22, Slides" }, now)).toBeUndefined();
    expect(requestLapse({ ...seminar, subject: "Re: Joint Seminar Nov 12, Slides" }, now)).toMatch(/event/);
  });
  it("expires pre-event slide review requests after the event day, while keeping post-event follow-ups", () => {
    const nov25 = new Date(2026, 10, 25, 12);
    const nov26 = new Date(2026, 10, 26, 12);
    const slides = request({
      subject: "Joint Seminar Nov 24 Slides",
      activityAt: "2026-11-24T00:36:35.000Z",
      suggestedAction: "Review the slides and share comments or suggestions.",
      priority: "high",
    });
    expect(eventAlreadyPassed(slides, new Date(2026, 10, 24, 18))).toBe(false);
    expect(eventAlreadyPassed(slides, nov25)).toBe(true);
    expect(requestLapse(slides, nov25)).toBeUndefined();
    expect(requestLapse(slides, nov26)).toMatch(/event/);

    const postEventFollowUp = { ...slides, subject: "Re: Joint Seminar Nov 24 Slides", activityAt: "2026-11-25T10:00:00.000Z" };
    expect(eventAlreadyPassed(postEventFollowUp, nov26)).toBe(false);
    expect(requestLapse(postEventFollowUp, nov26)).toBeUndefined();

    // Japanese deliverable submission is not expired, whereas Japanese slide review is.
    expect(eventAlreadyPassed(request({
      subject: "2026/11/24 会議",
      activityAt: "2026-11-24T01:00:00.000Z",
      suggestedAction: "資料を提出してください。",
    }), nov26)).toBe(false);
    expect(eventAlreadyPassed(request({
      subject: "2026-11-24 ゼミ",
      activityAt: "2026-11-24T01:00:00.000Z",
      suggestedAction: "スライドを確認してコメントをお願いします。",
    }), nov25)).toBe(true);

    // Explicit timezone keeps JST Nov 25 07:00 (Nov 24 22:00Z) as a post-event follow-up,
    // while Los Angeles Nov 24 17:00 (Nov 25 01:00Z) stays pre-event.
    expect(eventAlreadyPassed({ ...slides, activityAt: "2026-11-24T22:00:00.000Z", timeZone: "Asia/Tokyo" }, nov26)).toBe(false);
    expect(eventAlreadyPassed({ ...slides, activityAt: "2026-11-25T01:00:00.000Z", timeZone: "America/Los_Angeles" }, nov26)).toBe(true);
  });
  it("treats a date-only deadline as running to the end of that day", () => {
    const date = (offset: number) => { const d = new Date(now.getTime() + offset * day); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    expect(requestLapse(request({ dueAt: date(-7) }), now)).toBeUndefined();
    expect(requestLapse(request({ dueAt: date(-9) }), now)).toMatch(/7 days/);
  });
});
