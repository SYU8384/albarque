import {afterEach,expect,it,vi} from "vitest";
import {render,screen,waitFor,within} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {LIVE_CHECK_LIMIT_MS,UpdateScheduleDeletionReview} from "./UpdateScheduleDeletionReview";

vi.mock("next-intl",()=>({useLocale:()=>"en"}));
afterEach(()=>vi.unstubAllGlobals());

const proposals = ["one","two"].map((id,index)=>({
  occurrence:{id,title:"Seminar "+id,startsAt:`2026-11-${19+index}T10:40:00+09:00`,seriesId:"series"},
  reason:"Reason "+id,
  evidence:[{sourceId:"mail",title:"Schedule PDF",quote:"Source "+id}],
}));
const live = proposals.map(item=>({...item,revision:"revision-"+item.occurrence.id,available:true}));

it("shows saved proposals immediately, opens evidence, and verifies only the confirmed selection",async()=>{
  const fetchMock=vi.fn(async (_url:string,init?:RequestInit)=>Response.json(init?.method==="POST"?{status:"deleted"}:{proposals:live}));
  vi.stubGlobal("fetch",fetchMock);
  render(<UpdateScheduleDeletionReview id="finding" disabled={false} initialProposals={proposals} notes="Dec 10 needs confirmation."/>);
  expect(screen.getByText("Reason one")).toBeVisible();
  expect(screen.getByText("Dec 10 needs confirmation.")).toBeVisible();
  expect(screen.getByRole("button",{name:"Review removals"})).toBeDisabled();
  expect(fetchMock).not.toHaveBeenCalled();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button",{name:/^Show evidence for \w+, Nov 20, 2026$/}));
  expect(screen.getByText("Source two")).toBeVisible();
  await user.click(screen.getByRole("checkbox",{name:/Seminar one/}));
  await user.click(screen.getByRole("button",{name:"Review removals (1)"}));
  expect(fetchMock).not.toHaveBeenCalled();
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).queryByText(/Seminar two/)).toBeNull();
  await user.click(within(dialog).getByRole("button",{name:"Remove occurrence"}));
  await waitFor(()=>expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(fetchMock.mock.calls[0][0]).toBe("/api/manager/updates/schedule-review?id=finding&eventId=one");
  expect(JSON.parse(fetchMock.mock.calls[1][1]!.body as string)).toEqual({eventId:"one",revision:"revision-one"});
  expect(await screen.findByText("This occurrence was removed.")).toBeVisible();
  expect(screen.getByRole("checkbox",{name:/Seminar two/})).not.toBeChecked();
  expect(screen.getByText("1 removed from Google Calendar.")).toBeVisible();
});

it("states exactly what will be deleted before anything is selected",()=>{
  render(<UpdateScheduleDeletionReview id="finding" disabled={false} initialProposals={proposals.map(item=>({...item,occurrence:{...item.occurrence,title:"Prescott seminar"}}))}/>);
  expect(screen.getByText(/deleted from Google Calendar as a single occurrence of “Prescott seminar”\. The recurring series and every other date stay\./)).toBeVisible();
  expect(screen.getAllByText("Why:")).toHaveLength(2);
});

it("stops the whole selection if one saved proposal changed during live verification",async()=>{
  const fetchMock=vi.fn(async (_url:string,_init?:RequestInit)=>Response.json({proposals:[live[0],{...live[1],reason:"New reason"}]}));
  vi.stubGlobal("fetch",fetchMock);
  render(<UpdateScheduleDeletionReview id="finding" disabled={false} initialProposals={proposals}/>);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button",{name:"Select all"}));
  await user.click(screen.getByRole("button",{name:"Review removals (2)"}));
  await user.click(screen.getByRole("button",{name:"Remove 2 occurrences"}));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Nothing was removed");
  expect(alert).toHaveTextContent("Nov 20, 2026");
  expect(alert).not.toHaveTextContent("Nov 19, 2026");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][1]?.method).toBeUndefined();
});

it("gives up on a live check that never answers and says nothing was removed",async()=>{
  vi.useFakeTimers({shouldAdvanceTime:true});
  try {
    const fetchMock=vi.fn(()=>new Promise<Response>(()=>{}));
    vi.stubGlobal("fetch",fetchMock);
    render(<UpdateScheduleDeletionReview id="finding" disabled={false} initialProposals={proposals}/>);
    const user = userEvent.setup({advanceTimers:vi.advanceTimersByTime});
    await user.click(screen.getByRole("checkbox",{name:/Seminar one/}));
    await user.click(screen.getByRole("button",{name:"Review removals (1)"}));
    await user.click(screen.getByRole("button",{name:"Remove occurrence"}));
    expect(await screen.findByText(/Checking selected dates/)).toBeVisible();
    await vi.advanceTimersByTimeAsync(LIVE_CHECK_LIMIT_MS);
    expect(await screen.findByRole("alert")).toHaveTextContent("took too long. Nothing was removed.");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it("shows a date removed earlier as removed when the review is reopened, and reports new removals",async()=>{
  const fetchMock=vi.fn(async (_url:string,init?:RequestInit)=>Response.json(init?.method==="POST"?{status:"deleted"}:{proposals:live}));
  vi.stubGlobal("fetch",fetchMock);
  const onRemoved=vi.fn();
  render(<UpdateScheduleDeletionReview id="finding" disabled={false} onRemoved={onRemoved}
    initialProposals={[{...proposals[0],removal:"deleted"},proposals[1]]}/>);
  expect(screen.getByText("This occurrence was removed.")).toBeVisible();
  expect(screen.queryByText("Reason one")).toBeNull();
  expect(screen.getByRole("checkbox",{name:/Seminar one/})).toBeDisabled();
  expect(screen.queryByRole("button",{name:"Select all"})).toBeNull();
  const user=userEvent.setup();
  await user.click(screen.getByRole("checkbox",{name:/Seminar two/}));
  await user.click(screen.getByRole("button",{name:"Review removals (1)"}));
  await user.click(within(screen.getByRole("dialog")).getByRole("button",{name:"Remove occurrence"}));
  await waitFor(()=>expect(onRemoved).toHaveBeenCalledWith(1));
  expect(fetchMock.mock.calls[0][0]).toBe("/api/manager/updates/schedule-review?id=finding&eventId=two");
  expect(screen.getAllByText("This occurrence was removed.")).toHaveLength(2);
});
