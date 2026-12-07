import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";
import zh from "../../messages/zh-CN.json";
import { WorkCalendarSurface, CalendarEventEditor, type CalendarEventFormValue } from "../../src/components/manager-workspace/work-calendar-surface";
import { calendarSchemePreset } from "../../src/lib/calendar-scheme";
import type { WorkspaceCalendarItem, WorkspaceCalendarItemDraft } from "../../src/lib/types";
const locale = new URLSearchParams(location.search).get("locale") || "en";
const calls: { url: string; body: any }[] = []; (window as any).calls = calls;
const saves: WorkspaceCalendarItemDraft[] = []; (window as any).saves = saves;
const now = new Date(), date = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-14`;
window.fetch = async (url, init) => {
 const body = init?.body ? JSON.parse(String(init.body)) : undefined; calls.push({ url: String(url), body });
 let payload: unknown = {};
 if (String(url).includes("color-scheme/v2")) payload = { scheme: calendarSchemePreset("simple"), version: null, legacyVersion: null, source: "default" };
 else if (String(url).includes("/google")) payload = { connected: true, events: [] };
 else if (String(url).includes("/intake")) {
  const draft = { title: "Prescott seminar", startsAt: date+"T06:00:00.000Z", endsAt: date+"T07:00:00.000Z", allDay: false, location: "Room 302", notes: "", categoryId: "work-study" };
  const missing = body.messages.at(-1).content === "missing";
  payload = { reply: missing ? "What time does it end?" : body.images.length ? "I found two events in the picture." : "Review this event.", drafts: missing ? [{ ...draft, endsAt: null }] : body.images.length ? [draft, { ...draft, title: "Doctor visit", categoryId: "health", startsAt: date+"T08:00:00.000Z", endsAt: date+"T09:00:00.000Z" }] : [draft] };
 }
 if (String(url).includes("/intake") && (window as any).holdCalendarDraft) return new Promise(resolve => { (window as any).finishCalendarDraft = () => resolve(new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } })); });
 return new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
};
function Fixture() {
 const blank: CalendarEventFormValue = { title: "", startsAt: "", endsAt: "", allDay: false, location: "", notes: "", colorId: "", reminderMinutes: "" };
 const [form, setForm] = useState(blank), [items, setItems] = useState<WorkspaceCalendarItem[]>([]);
 async function save(item: WorkspaceCalendarItemDraft) { saves.push(item); setItems(old => [...old, { ...item, id: `saved-${saves.length}`, updatedAt: new Date().toISOString() }]); }
 return <WorkCalendarSurface items={items} onCreate={() => setForm(blank)} onSaveDraft={save} onEdit={() => {}} editor={(eventColors, scheme) => <CalendarEventEditor value={form} typeCategories={scheme.categories} eventColors={eventColors} onChange={(field,value) => setForm(old => ({ ...old, [field]: value }))} onSubmit={() => void save({ title: form.title, kind: "other", startsAt: form.startsAt || date+"T09:00:00Z", endsAt: form.endsAt || undefined, colorId: form.colorId })} />} />;
}
createRoot(document.getElementById("root")!).render(<NextIntlClientProvider locale={locale} messages={locale === "en" ? en : zh}><Fixture /></NextIntlClientProvider>);
