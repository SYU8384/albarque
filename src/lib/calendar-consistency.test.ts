import { expect,it } from "vitest";
import { compareCalendarColors, compareCalendarEvents, sameCalendarRepresentation, type AnalysisOccurrence } from "./calendar-consistency";
import { calendarSchemePreset, type SavedCalendarScheme } from "./calendar-scheme";
import { DEFAULT_GOOGLE_EVENT_COLORS } from "./google-calendar-colors";
const saved:SavedCalendarScheme={scheme:calendarSchemePreset("simple"),version:"v1",legacyVersion:null,source:"saved"};
const timed:AnalysisOccurrence={id:"timed",version:"v",title:"Jason Mraz concert — Tokyo Garden Theater",startsAt:"2026-11-10T19:00:00+09:00",endsAt:"2026-11-10T21:30:00+09:00",allDay:false,location:"Tokyo Garden Theater (Ariake Hall), Koto",notes:"2.5-hour block — concerts typically run about 2 hours.",colorId:"10"};
const allDay:AnalysisOccurrence={...timed,id:"google:mail",title:"Jason Mraz",startsAt:"2026-11-10",endsAt:"2026-11-11",allDay:true,transparent:true,eventType:"fromGmail",location:"Tokyo Garden Theater (Ariake Hall)",notes:"Original email: https://mail.google.com/mail/example",reminders:{useDefault:false,overrides:[{method:"popup",minutes:30}]}};
it("proposes a saved category color for an individual event, including intentional manual overrides",()=>{
 const [proposal]=compareCalendarColors([{...timed,manualColor:true}],saved);
 expect(proposal).toMatchObject({kind:"color",key:"color:timed",suggestedCategory:"Personal & leisure",suggestedColorId:"3",matchedKeyword:"concert",manualColor:true});
 expect(proposal.events).toHaveLength(1);
 const changed=structuredClone(saved);changed.scheme.categories.find(c=>c.id==="personal")!.colorId="9";
 expect(compareCalendarColors([timed],changed)[0].suggestedColorId).toBe("9");
});
it("does not flag matching, automatic, unknown, unmatched or disabled-scheme colors",()=>{
 for(const event of [{...timed,colorId:"3"},{...timed,colorId:undefined},{...timed,colorId:"unknown"},{...timed,title:"Unclassified entry"}])expect(compareCalendarColors([event],saved)).toEqual([]);
 expect(compareCalendarColors([timed],{...saved,source:"default"})).toEqual([]);
 expect(compareCalendarColors([timed],{...saved,scheme:{...saved.scheme,mode:"existing"}})).toEqual([]);
 const disabled=structuredClone(saved);disabled.scheme.categories.forEach(c=>c.enabled=false);
 expect(compareCalendarColors([timed],disabled)).toEqual([]);
});
it("does not duplicate mirrored color proposals or include declined/recurring events",()=>{
 const local={...timed,id:"local",externalId:"copy"};
 expect(compareCalendarColors([local,{...timed,id:"google:copy"}],saved).map(p=>p.retainedId)).toEqual(["local"]);
 expect(compareCalendarColors([{...timed,declined:true},{...timed,id:"series",seriesId:"recurring"}],saved)).toEqual([]);
});
it.each([["Prescott joint seminar", "seminar"], ["大学のゼミ", "ゼミ"], ["城市研究研讨课", "研讨课"]])("uses the enabled built-in study category for %s", (title, matchedKeyword) => {
 const builtIn: SavedCalendarScheme = { ...saved, source: "default", version: null };
 const event = { ...timed, id: "google:study", title, colorId: undefined, displayColor: "#0b8043" };
 expect(compareCalendarColors([event], builtIn)).toEqual([]);
 expect(compareCalendarColors([event], builtIn, DEFAULT_GOOGLE_EVENT_COLORS, true)[0]).toMatchObject({
   kind: "color", suggestedCategory: "Work & study", suggestedColorId: "9", matchedKeyword,
 });
 expect(compareCalendarColors([{ ...event, displayColor: DEFAULT_GOOGLE_EVENT_COLORS.find(color => color.id === "9")!.background }],
   builtIn, DEFAULT_GOOGLE_EVENT_COLORS, true)).toEqual([]);
});
it("uses the actual Google label/default color rather than a hidden legacy colorId",()=>{
 const inherited={...timed,id:"google:inherited",colorId:undefined,displayColor:"#ff0000"};
 expect(compareCalendarColors([inherited],saved)[0]).toMatchObject({suggestedColorId:"3"});
 const expected="#8e24aa";
 expect(compareCalendarColors([{...timed,id:"google:label",colorId:"10",displayColor:expected,privateLabelId:"private"}],saved)).toEqual([]);
});
it("treats Google's modern and legacy Tomato swatches as the same color", () => {
  const event = { ...timed, id: "google:dentist", title: "Dentist", colorId: undefined, privateLabelId: "personal", displayColor: "#d50000" };
  const palette = DEFAULT_GOOGLE_EVENT_COLORS.map(color => color.id === "11" ? { ...color, background: "#dc2127" } : color);
  expect(compareCalendarColors([event], saved, palette)).toEqual([]);
  expect(compareCalendarColors([{ ...event, displayColor: "#d50001" }], saved, palette)[0]).toMatchObject({
    suggestedColorId: "11", suggestedColorName: "Tomato",
  });
});
it("uses the connected palette and never proposes writing the same unlabelled Google color ID",()=>{
 expect(compareCalendarColors([{...timed,colorId:"3",displayColor:"#dbadff"}],saved)).toEqual([]);
 const palette=DEFAULT_GOOGLE_EVENT_COLORS.map(color=>color.id==="3"?{...color,background:"#dbadff"}:color);
 expect(compareCalendarColors([timed],saved,palette)[0]).toMatchObject({suggestedColorId:"3",suggestedColor:"#dbadff"});
 expect(compareCalendarColors([{...timed,colorId:"10",displayColor:"#dbadff",privateLabelId:"label"}],saved,palette)).toEqual([]);
});
it("compares the concert date-only/timed pair without losing provenance, reminders or end uncertainty",()=>{
 const [comparison]=compareCalendarEvents([allDay,timed],"Asia/Tokyo",saved);
 expect(comparison.retainedId).toBe("timed");expect(comparison.preserveNotes).toContain("https://mail.google.com");
 expect(comparison.warnings).toEqual(expect.arrayContaining(["estimated_end","different_reminders","date_only_copy"]));
 expect(comparison.suggestedCategory).toBe("Personal & leisure");expect(comparison.fields.find(field=>field.field==="time")?.uncertain).toBe(true);
 expect(compareCalendarEvents([timed,allDay],"Asia/Tokyo",saved)[0].key).toBe(comparison.key);
});
it("keeps intentional manual colors and uses the actual saved scheme",()=>{
 const scheme=structuredClone(saved);scheme.scheme.categories.find(c=>c.id==="personal")!.keywords.push("concert");
 const [comparison]=compareCalendarEvents([allDay,{...timed,manualColor:true,colorId:"11"}],"Asia/Tokyo",scheme);
 expect(comparison).toMatchObject({manualColor:true,suggestedCategory:"Personal & leisure",suggestedColorId:"3"});
});
it("does not merge distinct timed performances, doors/show, recurrence or different organizers",()=>{
 for(const patch of [{startsAt:"2026-11-10T20:00:00+09:00"},{title:"Jason Mraz doors"},{seriesId:"series"},{organizer:"other@example.test"}]){
  expect(sameCalendarRepresentation({...timed,organizer:"owner@example.test"},{...timed,id:"other",...patch},"Asia/Tokyo")).toBe(false);
 }
 expect(sameCalendarRepresentation(timed,{...allDay,seriesId:"series"},"Asia/Tokyo")).toBe(false);
});
it("distinguishes a synchronized mirror from redundant independent records",()=>{
 expect(compareCalendarEvents([{...timed,id:"local",externalId:"copy"},{...timed,id:"google:copy"}],"Asia/Tokyo",saved)).toEqual([]);
});
it("uses venue-local dates and declines ambiguous offset-free timed values",()=>{
 expect(sameCalendarRepresentation(allDay,{...timed,startsAt:"2026-11-10T02:00:00-08:00"},"Asia/Tokyo")).toBe(true);
 expect(sameCalendarRepresentation(allDay,{...timed,startsAt:"2026-11-10T19:00:00"},"Asia/Tokyo")).toBe(false);
 expect(sameCalendarRepresentation(allDay,{...timed,startsAt:"2026-11-11T19:00:00+09:00"},"Asia/Tokyo")).toBe(false);
});

it("reviews matching all-day concerts while preserving separate date ranges and venues",()=>{
 const copy={...allDay,id:"other",title:"Jason Mraz concert — Tokyo Garden Theater"};
 const [comparison]=compareCalendarEvents([allDay,copy],"Asia/Tokyo",saved);
 expect(comparison?.events).toHaveLength(2);
 expect(comparison.warnings).toContain("date_only_copy");
 for(const patch of [{endsAt:"2026-11-12"},{location:"Osaka Festival Hall"},{startsAt:"2026-11-11",endsAt:"2026-11-12"}]){
  expect(compareCalendarEvents([allDay,{...copy,...patch}],"Asia/Tokyo",saved)).toEqual([]);
 }
 expect(compareCalendarEvents([allDay,{...copy,endsAt:undefined}],"Asia/Tokyo",saved)).toEqual([]);
});

const bookedStay: AnalysisOccurrence = {
  id: "saved-stay", version: "v", title: "Stay at Example Beach Hotel", startsAt: "2026-12-24T07:00:00Z",
  endsAt: "2026-12-30T05:00:00Z", allDay: false, location: "115 Beach Road", notes: "Check-in at 14:00.",
};
const gmailStay: AnalysisOccurrence = {
  ...bookedStay, id: "google:stay", eventType: "fromGmail", startsAt: "2026-12-24", endsAt: "2026-12-31",
  allDay: true, displayColor: "#0b8043", location: "Example Beach Hotel", notes: "Original booking",
};

it("offers review for a Gmail stay and its timed copy, but never conflates distinct stays", () => {
  const [comparison] = compareCalendarEvents([gmailStay, bookedStay], "Asia/Tokyo", saved);
  expect(comparison?.events.map(event => event.id)).toEqual(["saved-stay", "google:stay"]);
  expect(comparison.suggestedCategory).toBe("Travel & commuting");
  for (const other of [
    { ...gmailStay, endsAt: "2027-01-02" },
    { ...gmailStay, title: "Stay at Another Beach Hotel" },
    { ...gmailStay, eventType: "default" },
    { ...gmailStay, seriesId: "recurring" },
  ]) expect(compareCalendarEvents([other, bookedStay], "Asia/Tokyo", saved)).toEqual([]);
});

it("offers the scheme color for an uncolored Gmail booking and preserves assigned colors", () => {
  expect(compareCalendarColors([gmailStay], saved)[0]).toMatchObject({
    kind: "color", retainedId: "google:stay", suggestedCategory: "Travel & commuting", suggestedColorId: "6",
  });
  for (const displayColor of [undefined, DEFAULT_GOOGLE_EVENT_COLORS.find(color => color.id === "6")?.background]) {
    expect(compareCalendarColors([{ ...gmailStay, displayColor }], saved)[0]?.suggestedColorId).toBe("6");
  }
  for (const event of [{ ...gmailStay, colorId: "9" }, { ...gmailStay, privateLabelId: "chosen-label" }]) {
    expect(compareCalendarColors([event], saved)).toEqual([]);
  }
});
