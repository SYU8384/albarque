import { describe, expect, it } from "vitest";
import { groupManagerChats } from "./manager-chat-history";
import type { ManagerConversation } from "./manager-routines";
const now = Date.parse("2026-10-26T00:00:00Z");
const chat = (id: string, days: number, extra: Partial<ManagerConversation> = {}): ManagerConversation => ({ id, title: id, titleSource: "automatic", createdAt: new Date(now-days*86400000).toISOString(), updatedAt: new Date(now-days*86400000).toISOString(), ...extra });
describe("chat history grouping", () => {
 it("folds overflow while keeping pinned and running chats visible", () => {
   const chats = Array.from({length: 15}, (_, i) => chat(String(i), i));
   const groups = groupManagerChats([...chats,chat("pin",90,{pinnedAt:"pinned"}),chat("running",90)],new Set(["running"]),now);
   expect(groups.visible.map(c=>c.id)).toContain("pin");expect(groups.visible.map(c=>c.id)).toContain("running");expect(groups.older.length).toBeGreaterThan(0);expect(groups.archived).toEqual([]);
   expect(new Set([...groups.visible,...groups.older].map(c=>c.id)).size).toBe(17);
 });
 it("automatically archives only inactive, unpinned, unprotected chats after 30 days", () => {
   const groups=groupManagerChats([chat("old",31),chat("boundary",30),chat("pin",40,{pinnedAt:"pin"}),chat("selected",40),chat("manual",1,{archivedAt:"archived"}),chat("invalid",0,{updatedAt:"invalid"})],new Set(["selected"]),now);
   expect(groups.archived.map(c=>c.id)).toEqual(["old","manual"]);expect(groups.visible.map(c=>c.id)).toEqual(expect.arrayContaining(["boundary","pin","selected","invalid"]));
 });
 it("restores age-archived chats when their activity timestamp advances without changing messages", () => {
   const old=chat("old",31);expect(groupManagerChats([old],new Set(),now).archived).toHaveLength(1);
   expect(groupManagerChats([{...old,updatedAt:new Date(now).toISOString()}],new Set(),now).visible).toHaveLength(1);
 });
});