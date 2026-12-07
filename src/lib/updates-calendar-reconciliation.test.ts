import { describe, expect, it } from "vitest";
import { calendarDiscrepancies, type ReviewOccurrence } from "./updates-calendar-reconciliation";

const now = Date.parse("2026-11-06T00:00:00+09:00");
const occurrence = (id: string, title: string, date: string, seriesId?: string): ReviewOccurrence => ({
  id, title, seriesId, startsAt: date + "T10:40:00+09:00", endsAt: date + "T12:20:00+09:00",
});

describe("calendar discrepancies", () => {
  const tuesday = occurrence("tuesday", "Nolan joint seminar", "2026-11-10");
  const thursday = occurrence("thursday", "Nolan seminar", "2026-11-12", "regular");
  const following = occurrence("following", "Nolan seminar", "2026-11-19", "regular");

  it("finds an alternate recurring slot during the initial scan without a time overlap", () => {
    expect(calendarDiscrepancies([thursday,following,tuesday],[],now)).toEqual([{
      key:"alternate:nolan seminar", kind:"alternate_slot", current:[tuesday,thursday,following],
    }]);
  });

  it("clears the alternate pattern when the stale occurrence disappears", () => {
    const checks = calendarDiscrepancies([tuesday,following],[tuesday,thursday,following],now);
    expect(checks.map(check => check.kind)).toEqual(["removed"]);
    expect(checks[0].previous).toEqual(thursday);
  });

  it("retains a change for rechecks and clears it when the original slot is restored", () => {
    const moved = {...thursday,location:"Room 210"};
    const first = calendarDiscrepancies([moved],[thursday],now);
    expect(first[0]).toMatchObject({kind:"changed",current:[moved],previous:thursday});
    expect(calendarDiscrepancies([moved],[moved],now,first)).toEqual(first);
    expect(calendarDiscrepancies([thursday],[moved],now,first)).toEqual([]);
  });

  it("does not equate two different organizers based on the activity name", () => {
    const other = {...tuesday,title:"Other joint seminar"};
    expect(calendarDiscrepancies([other,thursday,following],[],now)).toEqual([]);
  });

  it("surfaces overlap candidates separately and stops looking at past occurrences", () => {
    const other = occurrence("other","Committee meeting","2026-11-12");
    expect(calendarDiscrepancies([thursday,other],[],now).map(check => check.kind)).toEqual(["overlap"]);
    expect(calendarDiscrepancies([], [thursday], Date.parse("2026-11-13"))).toEqual([]);
  });
});


describe("informational calendar overlaps", () => {
  const marker = (id:string,title:string,startsAt="2026-11-23",endsAt="2026-11-24"):ReviewOccurrence => ({id,title,startsAt,endsAt,allDay:true});
  const lesson = occurrence("ta", "TA for Prof Hale", "2026-11-23");
  it("allows the academic notice to overlap the TA session and ICC English Hour", () => {
    const icc={...lesson,id:"icc",title:"ICC English Hour",startsAt:"2026-11-23T17:00:00+09:00",endsAt:"2026-11-23T18:00:00+09:00"};
    expect(calendarDiscrepancies([marker("holiday","Classes held — Labor Thanksgiving Day"),lesson,icc],[],now)).toEqual([]);
  });
  it("allows the special university holiday within winter holidays", () => {
    expect(calendarDiscrepancies([marker("winter","Winter Holidays","2026-12-22","2027-01-06"),marker("special","Special University Holiday","2026-12-25","2026-12-26")],[],now)).toEqual([]);
  });
  it("still catches real conflicts and all-day commitments", () => {
    const conference=marker("conference","Conference");
    expect(calendarDiscrepancies([conference,lesson],[],now).map(x=>x.kind)).toEqual(["overlap"]);
    expect(calendarDiscrepancies([{...conference,transparent:true},lesson],[],now)).toEqual([]);
  });
  it("retains changed date markers as evidence without generating overlap warnings", () => {
    const old=marker("holiday","Classes begin");
    const moved={...old,startsAt:"2026-11-24",endsAt:"2026-11-25"};
    expect(calendarDiscrepancies([moved],[old],now).map(x=>x.kind)).toEqual(["changed"]);
  });
});
