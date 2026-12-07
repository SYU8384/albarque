import { expect, it } from "vitest";
import { orderedUpdates, updateMessageText } from "./update-message";
import type { ChatMessage } from "./types";
it("retains dismissed, read, resolved and elapsed messages in newest-first history", () => {
  const old = { id: "old", role: "assistant", createdAt: "2020-01-01", body: "Your concert was yesterday.", calendarGap: { sourceId: "mail", sourceVersion: "v1", event: {} } } as ChatMessage;
  const latest = { ...old, id: "new", createdAt: "2026-11-08", calendarGap: undefined, updateFinding: { summary: "A new reply.", significance: "", nextStep: "", dismissed: true } } as ChatMessage;
  expect(orderedUpdates([old, { ...old, id: "reply", calendarGap: undefined, replyTo: { messageId: "old", preview: "" } }, latest]).map(item => item.id)).toEqual(["new", "old"]);
  expect(updateMessageText(latest)).toBe("A new reply.");
});

import { sourcesForUpdate, updateCitesEmail } from "./update-message";
const words = (en: string) => en;
const email = (id: string, quotes: string[], body = "A long enough quoted sentence appears here.") =>
  ({ type: "email", id, version: "v1", title: "Mail " + id, body, quotes }) as never;
const update = (extra: Partial<ChatMessage>) => ({ id: "u", role: "assistant", body: "", ...extra }) as ChatMessage;

it("lists as sources only the emails an Update quotes substantially, once each", () => {
  const quoted = "A long enough quoted sentence";
  const message = update({ updateFinding: { id: "f", summary: "S", significance: "", nextStep: "", urgent: false, sources: [
    email("cited", [quoted]), email("cited", [quoted]), email("context", []), email("short", ["Short"], "Short and more"),
  ] } });
  expect(sourcesForUpdate(message, words)).toEqual([{ id: "cited", title: "Mail cited" }]);
});

it("falls back to the original email wording for a calendar gap with no title", () => {
  const message = update({ calendarGap: { sourceId: "gap", sourceVersion: "v1", event: {} } as never });
  expect(sourcesForUpdate(message, words)).toEqual([{ id: "gap", title: "Original email" }]);
});

it("cites an email for the compose offer on any citation or quote, even a short one", () => {
  expect(updateCitesEmail(undefined)).toBe(false);
  expect(updateCitesEmail(update({}))).toBe(false);
  expect(updateCitesEmail(update({ citations: [{ id: "a", label: "A", sourceType: "email" }] as never }))).toBe(true);
  expect(updateCitesEmail(update({ updateFinding: { id: "f", summary: "", significance: "", nextStep: "", urgent: false, sources: [email("short", ["Hi"])] } }))).toBe(true);
  expect(updateCitesEmail(update({ updateFinding: { id: "f", summary: "", significance: "", nextStep: "", urgent: false, sources: [email("none", [])] } }))).toBe(false);
});
