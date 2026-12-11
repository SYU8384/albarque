// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => ({}) }));
const saved = vi.hoisted(() => ({ calls: [] as unknown[], install: undefined as unknown }));
vi.mock("./store", async (original) => ({
  ...(await original<typeof import("./store")>()),
  saveCompanion: vi.fn(async (_user: string, _id: string, change: unknown) => { saved.calls.push(change); }),
  getInstall: vi.fn(async () => saved.install),
}));
import { diaryExtension } from "@/lib/extensions/bundled/diary";
import { validateManifest, type ExtensionManifest } from "@/lib/extensions/manifest";
import type { RecordData } from "@/lib/extensions/records";
import type { CompanionSettings, CompanionState } from "@/lib/extensions/companion";
import { serializeRichText } from "@/lib/extensions/journal";
import { resolveView, type ExtensionContext } from "./runtime";
import { proposalDay } from "./companion-records";
import { ExtensionError, saveCompanion, type StoredRecord } from "./store";
import {
  albaDay, answerPrompt, maybeRecap, maybeRemind, forgetShownReminders, runCompanion, recapDue, decideAlbaEntry, forgetEntry, matchPerson, maybeAsk, maybeWrite, parseExtraction, planFromExtraction, readEntry, removeMention, zonedTimestamp,
  type CompanionDeps, type Extraction,
} from "./companion";

const TODAY = "2026-12-10";
const body = (...lines: string[]) => serializeRichText({ v: 1, blocks: lines.map((text) => ({ t: "p" as const, text })) });

/** In-memory records with the parts of ExtensionRecords the companion uses. */
function memory(manifest: ExtensionManifest) {
  const rows = new Map<string, StoredRecord>();
  let n = 0;
  const collection = (id: string) => manifest.collections.find((c) => c.id === id)!;
  const records = {
    userId: "user", db: {},
    collection,
    async insert(id: string, data: RecordData, options: { key?: string } = {}) {
      const key = options.key ? `rec_${options.key}` : `rec_${++n}`;
      const record: StoredRecord = { id: key, collection: id, data: { ...data }, source: rows.get(key)?.source ?? null, createdAt: "2026-12-10T00:00:00Z", updatedAt: "2026-12-10T00:00:00Z" };
      rows.set(key, record);
      return record;
    },
    async get(id: string, recordId: string) { const r = rows.get(recordId); return r?.collection === id ? r : undefined; },
    async update(id: string, recordId: string, patch: RecordData) {
      const r = rows.get(recordId);
      if (!r || r.collection !== id) throw new ExtensionError("not_found");
      r.data = { ...r.data, ...patch };
      return r;
    },
    async remove(id: string, recordId: string) { if (!rows.delete(recordId)) throw new ExtensionError("not_found"); void id; },
    async setSource(_id: string, recordId: string, source: Record<string, unknown>) { rows.get(recordId)!.source = source; },
    async single() { return undefined; },
    async list(id: string, options: { from?: string; to?: string; oldestFirst?: boolean; limit?: number } = {}) {
      const field = collection(id).dateField;
      const found = [...rows.values()].filter((r) => r.collection === id && (!field || ((!options.from || String(r.data[field]) >= options.from) && (!options.to || String(r.data[field]) <= options.to))))
        .sort((a, b) => (field ? String(b.data[field]).localeCompare(String(a.data[field])) : 0));
      if (options.oldestFirst) found.reverse();
      return found.slice(0, options.limit ?? found.length);
    },
  };
  return { rows, records };
}

function setup(settings: Partial<CompanionSettings> = { learning: true }, state: CompanionState = {}) {
  const { rows, records } = memory(diaryExtension);
  const context: ExtensionContext = {
    manifest: diaryExtension,
    install: { extensionId: diaryExtension.id, version: diaryExtension.version, schemaVersion: 1, enabled: true, pinned: false, pinOrder: 0, grantedPermissions: [...diaryExtension.permissions], settings: { companion: { learning: null, defaultPrivate: false, mode: "propose", evening: "21:30", prompts: true, albaEntries: true, recaps: true, placeLookups: false, reminder: false, reminderTime: "21:00", ...settings }, companionState: state }, installedAt: "" },
    records: records as never, today: TODAY, timeZone: "Asia/Tokyo",
  };
  saved.install = context.install;
  return { rows, records, context };
}

function deps(overrides: Partial<CompanionDeps> = {}): CompanionDeps & { model: ReturnType<typeof vi.fn>; propose: ReturnType<typeof vi.fn> } {
  return {
    model: vi.fn(async () => JSON.stringify({ people: [], places: [], todos: [], promises: [], facts: [] })),
    now: () => new Date("2026-12-10T14:00:00Z"), // 23:00 in Tokyo
    events: vi.fn(async () => []),
    people: vi.fn(async () => [{ id: "c_ken", names: ["Ken Tanaka", "田中健"] }]),
    propose: vi.fn(async (_u: string, _s: string, _l: string, m: { id: string }) => `proposal-${m.id}`),
    remember: vi.fn(async () => ({ proposal: "proposal-memory", memory: "mem_1" })),
    forget: vi.fn(async () => undefined),
    locale: vi.fn(async () => "en"),
    notify: vi.fn(async () => true),
    ...overrides,
  } as never;
}

beforeEach(() => { saved.calls = []; });

describe("reading an entry", () => {
  const text = "Dinner with Ken at Ichiran. Hospital tomorrow at 10. I'll call Mum this weekend. I started learning piano last month.";
  const extraction: Extraction = {
    people: [{ name: "Ken" }, { name: "Mei" }], places: [{ name: "Ichiran" }],
    todos: [{ title: "Hospital", date: "2026-12-11", time: "10:00", quote: "Hospital tomorrow at 10" }, { title: "Old thing", date: "2026-12-01", time: null, quote: "Hospital tomorrow" }],
    promises: [{ title: "Call Mum", due: "2026-12-13", quote: "I'll call Mum this weekend" }],
    facts: [{ title: "Learning piano", quote: "I started learning piano last month." }, { title: "Made up", quote: "I love cats and dogs very much" }],
  };

  it("keeps only items quoted from the entry, named in it, and not in the past", () => {
    const parsed = parseExtraction(JSON.stringify(extraction), text, "2026-12-10")!;
    expect(parsed.people.map((p) => p.name)).toEqual(["Ken"]);
    expect(parsed.todos.map((t) => t.title)).toEqual(["Hospital"]);
    expect(parsed.promises).toHaveLength(1);
    expect(parsed.facts.map((f) => f.title)).toEqual(["Learning piano"]);
    expect(parseExtraction("not json", text, "2026-12-10")).toBeUndefined();
  });

  it("turns local times into the user's time zone", () => {
    expect(zonedTimestamp("2026-12-11", "10:00", "Asia/Tokyo")).toBe("2026-12-11T10:00:00+09:00");
    expect(zonedTimestamp("2026-07-01", "09:30", "Europe/London")).toBe("2026-07-01T09:30:00+01:00");
    expect(zonedTimestamp("2026-12-11", "10:00", "America/New_York")).toBe("2026-12-11T10:00:00-05:00");
  });

  it("matches people by full name, other-language name, or a first name only one card has", () => {
    const people = [{ id: "a", names: ["Ken Tanaka", "田中健"] }, { id: "b", names: ["Mei Lin"] }, { id: "c", names: ["Mei Sato"] }];
    expect(matchPerson("ken tanaka", people)?.id).toBe("a");
    expect(matchPerson("田中健", people)?.id).toBe("a");
    expect(matchPerson("Ken", people)?.id).toBe("a");
    expect(matchPerson("Mei", people)).toBeUndefined();
  });

  it("links known people, proposes new ones, and turns to-dos and promises into calendar proposals", () => {
    const parsed = parseExtraction(JSON.stringify({ ...extraction, people: [{ name: "Ken" }, { name: "Ichiran" }] }), text, "2026-12-10")!;
    const plan = planFromExtraction({ ...parsed, people: [{ name: "Ken" }, { name: "Yuki" }] }, [{ id: "c_ken", names: ["Ken Tanaka"] }], { id: "e1", date: "2026-12-10" }, "Asia/Tokyo");
    const byKind = (k: string) => plan.mentions.filter((m) => m.kind === k);
    expect(byKind("person")).toEqual([
      expect.objectContaining({ label: "Ken", ref: "c_ken", state: "auto" }),
      expect.objectContaining({ label: "Yuki", state: "proposed", proposal: expect.objectContaining({ kind: "create_contact" }) }),
    ]);
    const todo = byKind("todo")[0].proposal as Extract<NonNullable<typeof plan.mentions[number]["proposal"]>, { kind: "create_calendar_item" }>;
    expect(todo.calendarItem).toMatchObject({ title: "Hospital", startsAt: "2026-12-11T10:00:00+09:00", endsAt: "2026-12-11T02:00:00.000Z", allDay: false });
    const promise = byKind("promise")[0].proposal as typeof todo;
    expect(promise.calendarItem).toMatchObject({ title: "Call Mum", kind: "reminder", allDay: true, startsAt: "2026-12-13T12:00:00.000Z" });
    expect(byKind("fact")[0]).toMatchObject({ state: "proposed", fact: { title: "Learning piano" } });
  });

  it("never sends a private entry, and reads a changed entry once", async () => {
    const { context, records, rows } = setup();
    const d = deps({ model: vi.fn(async () => JSON.stringify(extraction)) as never });
    const secret = await records.insert("entries", { date: TODAY, author: "you", private: true, body: body(text) });
    expect(await readEntry(context, secret, d)).toBe(0);
    expect(d.model).not.toHaveBeenCalled();

    const entry = await records.insert("entries", { date: TODAY, author: "you", private: false, body: body(text) });
    await readEntry(context, entry, d);
    expect(d.model).toHaveBeenCalledOnce();
    expect(String((d.model.mock.calls[0] as unknown[])[1] && (d.model.mock.calls[0][1] as { prompt: string }).prompt)).toContain("Hospital tomorrow at 10");
    const chips = [...rows.values()].filter((r) => r.collection === "mentions");
    expect(chips.map((c) => [c.data.kind, c.data.label, c.data.state])).toEqual(expect.arrayContaining([
      ["person", "Ken", "auto"], ["place", "Ichiran", "auto"], ["todo", "Hospital", "proposed"], ["promise", "Call Mum", "proposed"], ["fact", "Learning piano", "proposed"],
    ]));
    expect(chips.find((c) => c.data.kind === "todo")?.data.ref).toBe(`proposal-diary-todo-${entry.id}-0`);
    expect(chips.find((c) => c.data.kind === "fact")?.data.ref).toBe("mem_1");

    // Unchanged: no second reading.
    await readEntry(context, rows.get(entry.id)!, d);
    expect(d.model).toHaveBeenCalledOnce();
  });

  it("doesn't add a removed chip again, and forgets what an entry taught when asked", async () => {
    const { context, records, rows } = setup();
    const d = deps({ model: vi.fn(async () => JSON.stringify(extraction)) as never });
    const entry = await records.insert("entries", { date: TODAY, author: "you", body: body(text) });
    await readEntry(context, entry, d);
    const place = [...rows.values()].find((r) => r.collection === "mentions" && r.data.kind === "place")!;
    await removeMention(context, place.id);
    rows.get(entry.id)!.data.body = body(text, "More words.");
    await readEntry(context, rows.get(entry.id)!, d);
    expect([...rows.values()].some((r) => r.collection === "mentions" && r.data.kind === "place")).toBe(false);

    expect(await forgetEntry(context, entry.id, true, d)).toBe(1);
    expect(d.forget).toHaveBeenCalledWith("user", ["mem_1"]);
    expect([...rows.values()].some((r) => r.collection === "mentions")).toBe(false);
  });
});

describe("Alba's entry", () => {
  const events = [{ title: "Lunch with Ken", startsAt: "2026-12-10T12:00:00+09:00" }, { title: "Dentist", startsAt: "2026-12-10T15:00:00+09:00" }];
  const reply = JSON.stringify({ skip: false, paragraphs: ["Lunch with Ken, then the dentist at 3."] });

  it("is due an hour after the evening time, catching up one missed evening but never before the first run", () => {
    expect(albaDay("21:30", TODAY, "22:29")).toBeUndefined();
    expect(albaDay("21:30", TODAY, "22:30")).toBe(TODAY);
    expect(albaDay("21:30", TODAY, "08:00", "2026-12-08")).toBe("2026-12-09");
    expect(albaDay("21:30", TODAY, "08:00", "2026-12-09")).toBeUndefined();
    expect(albaDay("23:30", TODAY, "23:59", "2026-12-09")).toBe(TODAY);
  });

  it("writes nothing while Alba is off", async () => {
    const { context } = setup({ learning: false });
    const d = deps({ events: vi.fn(async () => events) });
    expect(await maybeWrite(context, d)).toBeUndefined();
    expect(d.events).not.toHaveBeenCalled();
  });

  it("skips a day with no events and no answers", async () => {
    const { context } = setup();
    const d = deps();
    expect(await maybeWrite(context, d)).toBeUndefined();
    expect(d.model).not.toHaveBeenCalled();
    expect(saved.calls).toContainEqual({ state: { lastAlbaDay: TODAY } });
  });

  it("proposes one entry from the calendar and answers, an hour after the evening time", async () => {
    const { context, records } = setup();
    await records.insert("prompts", { date: TODAY, question: "How was lunch with Ken?", answer: "Great ramen.", state: "answered" });
    const d = deps({ events: vi.fn(async () => events), model: vi.fn(async () => reply) as never });
    const early = deps({ now: () => new Date("2026-12-10T12:45:00Z"), events: vi.fn(async () => events) }); // 21:45 Tokyo
    expect(await maybeWrite({ ...context, install: { ...context.install, settings: { ...context.install.settings, companionState: { lastAlbaDay: "2026-12-09" } } } }, early)).toBeUndefined();

    const written = await maybeWrite(context, d);
    expect(written?.data).toMatchObject({ date: TODAY, author: "alba", status: "proposed", private: false });
    const prompt = (d.model.mock.calls[0][1] as { prompt: string }).prompt;
    expect(prompt).toContain("Dentist");
    expect(prompt).toContain("Great ramen.");

    const view = await resolveView({ ...context, today: TODAY }, "today", "en");
    const card = view.blocks.find((b) => b.type === "companion") as Extract<typeof view.blocks[number], { type: "companion" }>;
    expect(card.proposals.map((p) => p.id)).toEqual([written!.id]);
    const composer = view.blocks.find((b) => b.type === "composer") as Extract<typeof view.blocks[number], { type: "composer" }>;
    expect(composer.entries).toHaveLength(0);
    const month = (await resolveView(context, "month", "en")).blocks[0] as Extract<typeof view.blocks[number], { type: "month" }>;
    expect(month.days).toHaveLength(0);

    await decideAlbaEntry(context, written!.id, "always");
    expect(saved.calls).toContainEqual({ patch: { mode: "auto" } });
    const kept = (await resolveView(context, "month", "en")).blocks[0] as typeof month;
    expect(kept.days).toEqual([expect.objectContaining({ date: TODAY, alba: true })]);
  });

  it("writes straight into the diary in Auto-write", async () => {
    const { context } = setup({ learning: true, mode: "auto" });
    const written = await maybeWrite(context, deps({ events: vi.fn(async () => events), model: vi.fn(async () => reply) as never }));
    expect(written?.data.status).toBe("kept");
  });
});

describe("the evening question", () => {
  it("asks after three quiet days, about today's events, once", async () => {
    const { context, rows } = setup();
    const d = deps({ events: vi.fn(async () => [{ title: "Lunch with Ken", startsAt: "2026-12-10T12:00:00+09:00" }]), model: vi.fn(async () => JSON.stringify({ question: "You had lunch with Ken. How did it go?" })) as never });
    const asked = await maybeAsk(context, d);
    expect(asked?.data).toMatchObject({ date: TODAY, question: "You had lunch with Ken. How did it go?", state: "asked" });
    expect(d.notify).toHaveBeenCalledOnce();
    await answerPrompt(context, asked!.id, "  Great ramen.  ");
    expect(rows.get(asked!.id)!.data).toMatchObject({ answer: "Great ramen.", state: "answered" });
  });

  it("stays quiet when the user wrote recently, or skipped yesterday's question", async () => {
    const wrote = setup();
    await wrote.records.insert("entries", { date: "2026-12-09", author: "you", body: body("Hello there") });
    expect(await maybeAsk(wrote.context, deps())).toBeUndefined();

    const skipped = setup();
    await skipped.records.insert("prompts", { date: "2026-12-09", question: "How was it?", state: "dismissed" });
    const d = deps();
    expect(await maybeAsk(skipped.context, d)).toBeUndefined();
    expect(d.events).not.toHaveBeenCalled();
  });
});

describe("the companion manifest", () => {
  it("accepts the Diary and checks the companion section", () => {
    expect(() => validateManifest(diaryExtension)).not.toThrow();
    const broken = { ...diaryExtension, permissions: ["media"] } as unknown as ExtensionManifest;
    expect(() => validateManifest(broken)).toThrow(/companion needs the ai and workspace.propose permissions/);
    const noStatus = { ...diaryExtension, companion: { ...diaryExtension.companion!, fields: { ...diaryExtension.companion!.fields, status: "mood" } } };
    expect(() => validateManifest(noStatus)).toThrow(/companion status must be an enum with proposed and kept/);
  });
});

describe("recaps", () => {
  it("counts a late recap's waiting days from when it was written", () => {
    expect(proposalDay({ data: { date: "2026-12-06" }, createdAt: "2026-12-09T13:00:00.000Z" }, "date")).toBe("2026-12-09");
    expect(proposalDay({ data: { date: "2026-12-10" }, createdAt: "2026-12-10T13:00:00.000Z" }, "date")).toBe("2026-12-10");
  });


  const SUNDAY = "2026-12-13";
  const sundayNight = () => new Date("2026-12-13T14:00:00Z"); // 23:00 in Tokyo
  const entry = (date: string, text: string, extra: RecordData = {}) => ({ date, author: "you", body: body(text), ...extra });

  it("is due on Sunday (or 31 December) an hour after the evening time, and catches up a missed one only after the first", () => {
    expect(recapDue("week", "21:30", SUNDAY, "22:30")).toBe(SUNDAY);
    expect(recapDue("week", "21:30", SUNDAY, "22:00")).toBeUndefined();
    expect(recapDue("week", "21:30", "2026-12-14", "09:00")).toBeUndefined();
    expect(recapDue("week", "21:30", "2026-12-14", "09:00", "2026-12-06")).toBe(SUNDAY);
    expect(recapDue("week", "21:30", "2026-12-18", "09:00", "2026-12-06")).toBeUndefined();
    expect(recapDue("year", "21:30", "2026-12-31", "23:00")).toBe("2026-12-31");
    expect(recapDue("year", "21:30", "2027-01-02", "08:00", "2025-12-31")).toBe("2026-12-31");
    expect(recapDue("year", "21:30", "2026-12-13", "23:00")).toBeUndefined();
  });

  it("writes the week from the user's own entries, never private or Alba's ones, with photos from the best days", async () => {
    const { context, records } = setup();
    await records.insert("entries", entry("2026-12-08", "Lunch with Ken at Ichiran.", { mood: "good", photos: "m_aaaaaaaaaaaaaaaaaaaaaaaa.jpg" }));
    await records.insert("entries", entry("2026-12-10", "Finished the trip plan. A lovely evening walk.", { mood: "great", photos: "m_bbbbbbbbbbbbbbbbbbbbbbbb.jpg,m_cccccccccccccccccccccccc.jpg" }));
    await records.insert("entries", entry("2026-12-11", "Something I keep to myself.", { mood: "bad", private: true, photos: "m_dddddddddddddddddddddddd.jpg" }));
    await records.insert("entries", { date: "2026-12-12", author: "alba", status: "kept", body: body("Dentist at 3.") });
    const d = deps({ now: sundayNight, model: vi.fn(async () => JSON.stringify({ skip: false, title: "A week of small wins", paragraphs: ["Lunch with Ken, then the trip plan was done."] })) });
    const written = await maybeRecap(context, "week", d);
    expect(written?.data).toMatchObject({ date: SUNDAY, author: "alba", status: "proposed", recap: "week", photos: "m_bbbbbbbbbbbbbbbbbbbbbbbb.jpg,m_aaaaaaaaaaaaaaaaaaaaaaaa.jpg", layout: "grid" });
    const prompt = String(d.model.mock.calls[0][1].prompt);
    expect(prompt).toContain("Ichiran");
    expect(prompt).not.toContain("keep to myself");
    expect(prompt).not.toContain("Dentist");
    expect(prompt).not.toContain("m_bbbb");
    expect(saved.calls).toContainEqual({ state: { lastWeekRecap: SUNDAY } });
  });

  it("doesn't stop Alba's own entry for Sunday", async () => {
    const { context, records } = setup();
    await records.insert("entries", { date: SUNDAY, author: "alba", status: "proposed", recap: "week", body: body("A week") });
    const d = deps({ now: sundayNight, events: vi.fn(async () => [{ title: "Brunch with Mei", startsAt: `${SUNDAY}T11:00:00+09:00` }]),
      model: vi.fn(async () => JSON.stringify({ skip: false, paragraphs: ["Brunch with Mei."] })) });
    expect((await maybeWrite(context, d))?.data.body).toBeDefined();
  });

  it("skips a quiet week, and does nothing while recaps or Alba are off", async () => {
    const { context, records } = setup();
    await records.insert("entries", entry("2026-12-09", "Only one day."));
    const d = deps({ now: sundayNight });
    expect(await maybeRecap(context, "week", d)).toBeUndefined();
    expect(d.model).not.toHaveBeenCalled();
    expect(saved.calls).toContainEqual({ state: { lastWeekRecap: SUNDAY } });
    expect(await maybeRecap(setup({ learning: true, recaps: false }).context, "week", d)).toBeUndefined();
    expect(await maybeRecap(setup({ learning: false }).context, "week", d)).toBeUndefined();
  });
});

describe("daily reminder", () => {
  beforeEach(() => { saved.calls = []; forgetShownReminders(); });

  it("reminds once after the chosen time, without Alba, and mentions memories without content", async () => {
    const { records, context } = setup({ learning: false, reminder: true, reminderTime: "21:00" });
    await records.insert("entries", { date: "2025-12-10", author: "you", body: body("Secret") });
    const d = deps();
    await runCompanion(context, d);
    expect(d.notify).toHaveBeenCalledWith("Diary", "A minute for today's page? You also have memories from this day.", "/extensions/diary");
    expect(saved.calls).toContainEqual({ state: { lastReminderDay: TODAY } });
    expect(d.model).not.toHaveBeenCalled();
  });

  it("stays quiet before the time, after it already ran today, when off, or once the user wrote", async () => {
    const early = setup({ reminder: true, reminderTime: "23:30" });
    expect(await maybeRemind(early.context, deps())).toBe(false);
    const ran = setup({ reminder: true, reminderTime: "21:00" }, { lastReminderDay: TODAY });
    expect(await maybeRemind(ran.context, deps())).toBe(false);
    const off = setup({ reminder: false });
    expect(await maybeRemind(off.context, deps())).toBe(false);
    const wrote = setup({ reminder: true, reminderTime: "21:00" });
    await wrote.records.insert("entries", { date: TODAY, author: "you", mood: "good" });
    const d = deps();
    expect(await maybeRemind(wrote.context, d)).toBe(false);
    expect(d.notify).not.toHaveBeenCalled();
  });

  it("still reminds when only Alba wrote today", async () => {
    const { records, context } = setup({ reminder: true, reminderTime: "21:00" });
    await records.insert("entries", { date: TODAY, author: "alba", status: "proposed", body: body("Dentist at 3") });
    const d = deps({ locale: vi.fn(async () => "ja") });
    expect(await maybeRemind(context, d)).toBe(true);
    expect(d.notify).toHaveBeenCalledWith("日記", "今日のページを1分だけ書きませんか？", "/extensions/diary");
  });

  it("keeps the day when no notification could be shown, and says nothing of memories on a locked diary", async () => {
    const quiet = setup({ reminder: true, reminderTime: "21:00" });
    await quiet.records.insert("entries", { date: "2026-11-10", author: "you", body: body("A month ago") });
    expect(await maybeRemind(quiet.context, deps({ notify: vi.fn(async () => false) }))).toBe(false);
    expect(saved.calls).toEqual([]);
    const d = deps();
    expect(await maybeRemind(quiet.context, d)).toBe(true);
    expect(d.notify).toHaveBeenCalledWith("Diary", "A minute for today's page? You also have memories from this day.", "/extensions/diary");
    forgetShownReminders();
    const locked = setup({ reminder: true, reminderTime: "21:00" });
    (locked.context.install.settings as Record<string, unknown>).lock = { epoch: 1, minutes: 15 };
    await locked.records.insert("entries", { date: "2025-12-10", author: "you", body: body("Secret") });
    const l = deps();
    expect(await maybeRemind(locked.context, l)).toBe(true);
    expect(l.notify).toHaveBeenCalledWith("Diary", "A minute for today's page?", "/extensions/diary");
  });

  it("drops the memories sentence when a PIN is set while the reminder runs", async () => {
    const { records, context } = setup({ reminder: true, reminderTime: "21:00" });
    await records.insert("entries", { date: "2025-12-10", author: "you", body: body("Secret") });
    saved.install = { ...context.install, settings: { ...context.install.settings, lock: { epoch: 1, minutes: 15 } } };
    const d = deps();
    expect(await maybeRemind(context, d)).toBe(true);
    expect(d.notify).toHaveBeenCalledWith("Diary", "A minute for today's page?", "/extensions/diary");
  });

  it("sends nothing when the reminder was turned off or the diary reinstalled while it ran", async () => {
    const off = setup({ reminder: true, reminderTime: "21:00" });
    saved.install = { ...off.context.install, settings: { ...off.context.install.settings, companion: { ...off.context.install.settings.companion, reminder: false } } };
    const d = deps();
    expect(await maybeRemind(off.context, d)).toBe(false);
    const reinstalled = setup({ reminder: true, reminderTime: "21:00" });
    saved.install = { ...reinstalled.context.install, installedAt: "2026-12-11T01:00:00.000Z" };
    expect(await maybeRemind(reinstalled.context, d)).toBe(false);
    expect(d.notify).not.toHaveBeenCalled();
    expect(saved.calls).toEqual([]);
  });

  it("finds memories however far back the diary goes", async () => {
    const { records, context } = setup({ reminder: true, reminderTime: "21:00" });
    await records.insert("entries", { date: "1990-12-10", author: "you", body: body("Long ago") });
    const d = deps();
    expect(await maybeRemind(context, d)).toBe(true);
    expect(d.notify).toHaveBeenCalledWith("Diary", "A minute for today's page? You also have memories from this day.", "/extensions/diary");
  });

  it("waits for a later reminder time set while it ran", async () => {
    const { context } = setup({ reminder: true, reminderTime: "21:00" });
    saved.install = { ...context.install, settings: { ...context.install.settings, companion: { ...context.install.settings.companion, reminderTime: "23:30" } } };
    const d = deps();
    expect(await maybeRemind(context, d)).toBe(false);
    expect(d.notify).not.toHaveBeenCalled();
    expect(saved.calls).toEqual([]);
  });

  it("skips the reminder when today's page is written while it runs", async () => {
    const { records, context } = setup({ reminder: true, reminderTime: "21:00" });
    const d = deps({ locale: vi.fn(async () => { await records.insert("entries", { date: TODAY, author: "you", body: body("Written just now") }); return "en"; }) });
    expect(await maybeRemind(context, d)).toBe(false);
    expect(d.notify).not.toHaveBeenCalled();
    expect(saved.calls).toEqual([{ state: { lastReminderDay: TODAY } }]);
  });

  it("leaves the reminder to the next run when this one crossed midnight", async () => {
    const { context } = setup({ reminder: true, reminderTime: "00:00" });
    const times = [new Date("2026-12-10T14:59:59Z"), new Date("2026-12-10T15:00:01Z")]; // 23:59:59, then 00:00:01 in Tokyo
    const d = deps({ now: () => times.shift() ?? new Date("2026-12-10T15:00:01Z") });
    expect(await maybeRemind(context, d)).toBe(false);
    expect(d.notify).not.toHaveBeenCalled();
    expect(saved.calls).toEqual([]);
  });

  it("drops the memories sentence for a PIN set while today's entries are checked again", async () => {
    const { records, context } = setup({ reminder: true, reminderTime: "21:00" });
    await records.insert("entries", { date: "2025-12-10", author: "you", body: body("Secret") });
    const list = records.list.bind(records);
    let calls = 0;
    records.list = (async (...args: Parameters<typeof list>) => {
      // The second look at today's entries is the last read before the install is read again.
      if (args[1]?.from === TODAY && ++calls === 2) saved.install = { ...context.install, settings: { ...context.install.settings, lock: { epoch: 1, minutes: 15 } } };
      return list(...args);
    }) as typeof records.list;
    const d = deps();
    expect(await maybeRemind(context, d)).toBe(true);
    expect(d.notify).toHaveBeenCalledWith("Diary", "A minute for today's page?", "/extensions/diary");
  });

  it("marks the day only on the install it opened", async () => {
    const { context } = setup({ reminder: true, reminderTime: "21:00" });
    await maybeRemind(context, deps());
    expect(vi.mocked(saveCompanion).mock.calls.at(-1)?.[4]).toBe(context.install.installedAt);
  });

  it("doesn't show the same reminder twice when saving the day failed", async () => {
    const { context } = setup({ reminder: true, reminderTime: "21:00" });
    const d = deps();
    vi.mocked(saveCompanion).mockRejectedValueOnce(new Error("database down"));
    await expect(maybeRemind(context, d)).rejects.toThrow("database down");
    // The day wasn't saved (the install still has no lastReminderDay), but the run remembers it.
    expect(await maybeRemind(context, d)).toBe(false);
    expect(d.notify).toHaveBeenCalledOnce();
  });
});
