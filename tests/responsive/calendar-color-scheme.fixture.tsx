import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";
import ja from "../../messages/ja.json";
import zh from "../../messages/zh-CN.json";
import { CalendarEventEditor, WorkCalendarSurface, type CalendarEventFormValue } from "../../src/components/manager-workspace/work-calendar-surface";
import { calendarSchemeFromLegacy, calendarSchemePreset, reviewCalendarScheme, type SavedCalendarScheme } from "../../src/lib/calendar-scheme";
import { DEFAULT_CALENDAR_COLOR_RULES } from "../../src/lib/calendar-color-scheme";
const params = new URLSearchParams(location.search), locale = params.get("locale") || "en";
const calls: unknown[] = []; (window as any).calls = calls;
let saved: SavedCalendarScheme = params.has("legacy")
  ? { scheme: calendarSchemeFromLegacy(DEFAULT_CALENDAR_COLOR_RULES), version: null, legacyVersion: "33333333-3333-3333-3333-333333333333", source: "legacy" }
  : { scheme: calendarSchemePreset("simple"), version: null, legacyVersion: null, source: "default" };
if (params.has("grouped")) {
  const scheme = calendarSchemePreset("detailed"); scheme.categories[0].enabled = false;
  saved = { scheme, version: "44444444-4444-4444-4444-444444444444", legacyVersion: null, source: "saved" };
}
const now = new Date(), date = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-14";
window.fetch = async (url, init) => {
  const u = String(url), body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ url: u, method: init?.method, body });
  let payload: unknown = {};
  if (u === "/api/calendar/color-scheme/v2") {
    if (body?.action === "review") payload = reviewCalendarScheme(body.scheme, saved.scheme, body.events, body.resolutions, body.palette, body.locale);
    else if (body?.action === "confirm") { saved = { scheme: body.scheme, version: "11111111-1111-1111-1111-111111111111", legacyVersion: null, source: "saved" }; payload = saved; }
    else payload = saved;
  } else if (u.startsWith("/api/calendar/google")) payload = { connected: true, events: [
    { id: "medical", title: "Urgent dentist appointment", startsAt: date, allDay: true, displayColor: "#616161", albarqueEvent: false, htmlLink: "https://calendar.google.com/event" },
    { id: "coffee", title: "Coffee with friends", startsAt: date, allDay: true, displayColor: "#616161", albarqueEvent: false },
    { id: "teaching", title: "TA teaching", startsAt: date, allDay: true, displayColor: "#616161", albarqueEvent: false }
  ] };
  return new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
};
function Fixture() {
  const blank: CalendarEventFormValue = { title: "", startsAt: "", endsAt: "", allDay: false, location: "", notes: "", colorId: "", reminderMinutes: "" };
  const [form, setForm] = useState(blank), [items, setItems] = useState<any[]>([]), [editingId, setEditingId] = useState<string | undefined>();
  function save() {
    const item = { id: editingId ?? "local", title: form.title, kind: "other", startsAt: form.startsAt || date + "T09:00:00Z", endsAt: form.endsAt || undefined, allDay: form.allDay, notes: form.notes, location: form.location, colorId: form.colorId || undefined, updatedAt: new Date().toISOString() };
    setItems((previous) => [...previous.filter((old) => old.id !== item.id), item]); setForm(blank); setEditingId(undefined);
  }
  return <WorkCalendarSurface items={items} onCreate={() => { setForm(blank); setEditingId(undefined); }} editor={<CalendarEventEditor value={form} onChange={(field, value) => setForm((old) => ({ ...old, [field]: value }))} onSubmit={save} editing={Boolean(editingId)} />} onEdit={(item) => { setEditingId(item.id); setForm({ title: item.title, startsAt: item.startsAt, endsAt: item.endsAt ?? "", allDay: item.allDay ?? false, location: item.location ?? "", notes: item.notes ?? "", colorId: item.colorId ?? "", reminderMinutes: "" }); }} />;
}
createRoot(document.getElementById("root")!).render(<NextIntlClientProvider locale={locale} messages={locale === "ja" ? ja : locale === "zh-CN" ? zh : en}><Fixture /></NextIntlClientProvider>);
