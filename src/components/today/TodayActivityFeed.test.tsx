import { useState } from "react";
import { fireEvent, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { TodayActivityFeed, type TodayActivityRow } from "./TodayActivityFeed";
import type { todayActionKinds } from "@/lib/today-activity";
const rows:TodayActivityRow[]=[{key:"reply",kind:"reply",title:"Sam asked about your research.",at:"2026-11-11",unread:true,onOpen:vi.fn()},{key:"proposal",kind:"proposal",title:"Mina suggests adding the appointment.",at:"2026-11-10",unread:false,onOpen:vi.fn()},{key:"conflict",kind:"conflict",title:"Two events overlap.",at:"2026-11-09",unread:false,onOpen:vi.fn()}];
function Harness(){const [filter,setFilter]=useState<typeof todayActionKinds[number]>("all"),[opened,setOpened]=useState(false);return <TodayActivityFeed rows={rows.map(row=>row.key==="reply"?{...row,unread:!opened,onOpen:()=>setOpened(true)}:row)} name="Mina" loading={false} errors={[]} retry={()=>{}} filter={filter} onFilter={setFilter} expanded={false} onExpand={()=>{}}/>;}
it("filters one mixed feed by primary action with accurate counts and keyboard tabs",()=>{
 renderWithIntl(<Harness/>);
 const panel=screen.getByRole("tabpanel");
 expect(within(panel).getAllByRole("button")).toHaveLength(3);
 expect(screen.queryByRole("tab",{name:/FYI/})).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole("tab",{name:"Reply 1"}));
 expect(within(panel).getAllByRole("button")).toHaveLength(1);
 expect(within(panel).getByText("Sam asked about your research.")).toBeInTheDocument();
 fireEvent.keyDown(screen.getByRole("tab",{name:"Reply 1"}),{key:"ArrowRight"});
 expect(screen.getByRole("tab",{name:"Proposals 1"})).toHaveAttribute("aria-selected","true");
 expect(within(panel).getByText("Mina suggests adding the appointment.")).toBeInTheDocument();
 expect(within(panel).queryByText("Sam asked about your research.")).not.toBeInTheDocument();
 fireEvent.keyDown(screen.getByRole("tab",{name:"Proposals 1"}),{key:"End"});
 expect(screen.getByRole("tab",{name:"Tasks 0"})).toHaveFocus();
});
it("removes New synchronously on open without completing or removing the item",()=>{
 renderWithIntl(<Harness/>);
 fireEvent.click(screen.getByRole("button",{name:/Sam asked about your research/}));
 expect(screen.queryByText("New")).not.toBeInTheDocument();
 expect(screen.getByText("Sam asked about your research.")).toBeInTheDocument();
 expect(screen.getByRole("tab",{name:"All 3"})).toBeInTheDocument();
});

it("ranks important requests first and lets the user switch to newest without changing counts", () => {
  renderWithIntl(<Harness />);
  const panel = within(screen.getByRole("tabpanel"));
  expect(panel.getAllByRole("button")[0]).toHaveTextContent("Two events overlap.");
  expect(panel.queryByText("Conflict to resolve")).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole("combobox", { name: "Sort activity" }), { target: { value: "newest" } });
  expect(panel.getAllByRole("button")[0]).toHaveTextContent("Sam asked about your research.");
  expect(screen.getByRole("tab", { name: "All 3" })).toBeInTheDocument();
});

it("says when a later deadline falls and offers the older requests that left the shortlist", () => {
  const openOlder = vi.fn();
  const now = new Date(2026, 10, 11, 12);
  const dated: TodayActivityRow[] = [
    { ...rows[0], key: "later", title: "Send the signed form.", deadline: "2026-11-20" },
    { ...rows[0], key: "soon", title: "Confirm the booking.", deadline: "2026-11-11" },
  ];
  const feed = (older: number) => <TodayActivityFeed rows={dated} name="Mina" loading={false} errors={[]} retry={() => {}} filter="all"
    onFilter={() => {}} expanded={false} onExpand={() => {}} now={now} older={{ count: older, onOpen: openOlder }} />;
  const view = renderWithIntl(feed(2));
  const panel = within(screen.getByRole("tabpanel"));
  expect(panel.getAllByRole("button")[0]).toHaveTextContent("Confirm the booking.");
  expect(panel.getAllByRole("button")[0]).toHaveTextContent("Due within a day");
  expect(panel.getAllByRole("button")[1]).toHaveTextContent("Due Nov 20");
  fireEvent.click(screen.getByRole("button", { name: "Review older items 2" }));
  expect(openOlder).toHaveBeenCalledOnce();
  view.unmount();
  renderWithIntl(feed(0));
  expect(screen.queryByRole("button", { name: /Review older items/ })).not.toBeInTheDocument();
});

it("shows five rows on phones and expands the rest in place, resetting when the filter changes", () => {
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === "(max-width: 700px)", media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
  try {
    const many: TodayActivityRow[] = Array.from({ length: 8 }, (_, index) => ({
      key: "reply-" + index, kind: "reply", title: "Request " + index, at: "2026-11-" + String(10 + index), unread: false, onOpen: vi.fn(),
    }));
    function PhoneHarness() {
      const [filter, setFilter] = useState<typeof todayActionKinds[number]>("all");
      return <TodayActivityFeed rows={many} name="Mina" loading={false} errors={[]} retry={() => {}} filter={filter} onFilter={setFilter} expanded={false} onExpand={() => {}} />;
    }
    renderWithIntl(<PhoneHarness />);
    const panel = within(screen.getByRole("tabpanel"));
    expect(panel.getAllByRole("button", { name: /^Request / })).toHaveLength(5);
    fireEvent.click(panel.getByRole("button", { name: "Show 3 more" }));
    expect(panel.getAllByRole("button", { name: /^Request / })).toHaveLength(8);
    expect(panel.queryByRole("button", { name: /more$/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Reply 8" }));
    expect(panel.getAllByRole("button", { name: /^Request / })).toHaveLength(5);
    expect(screen.getByRole("tab", { name: "All 8" })).toBeInTheDocument();
  } finally {
    window.matchMedia = originalMatchMedia;
  }
});

it("does not limit rows on wider screens or in the expanded activity view", () => {
  const many: TodayActivityRow[] = Array.from({ length: 8 }, (_, index) => ({
    key: "reply-" + index, kind: "reply", title: "Request " + index, at: "2026-11-" + String(10 + index), unread: false, onOpen: vi.fn(),
  }));
  renderWithIntl(<TodayActivityFeed rows={many} name="Mina" loading={false} errors={[]} retry={() => {}} filter="all" onFilter={() => {}} expanded={false} onExpand={() => {}} />);
  expect(within(screen.getByRole("tabpanel")).getAllByRole("button", { name: /^Request / })).toHaveLength(8);
});
