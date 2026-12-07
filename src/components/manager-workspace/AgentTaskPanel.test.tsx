import {act,cleanup,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({get:vi.fn(),send:vi.fn()}));
vi.mock("next-intl",()=>({useLocale:()=>"en",useTranslations:()=> (key:string)=>key}));
vi.mock("@/lib/api/client",()=>({apiGet:m.get,apiSend:m.send}));
import {AgentTaskPanel} from "./AgentTaskPanel";
const task={id:"task",conversationId:"chat",title:"Research",status:"running",createdAt:"2026-11-10T00:00:00Z",updatedAt:"2026-11-10T00:00:00Z"};
beforeEach(()=>{vi.clearAllMocks();m.get.mockResolvedValue({tasks:[]});m.send.mockResolvedValue({});});
it("shows an empty one-time task list without a second composer",async()=>{
 m.get.mockResolvedValue({tasks:[],canStart:false});const view=render(<AgentTaskPanel userId="owner" onSelectConversation={vi.fn()} onChanged={vi.fn()}/>);
 await waitFor(()=>expect(m.get).toHaveBeenCalled());expect(view.container).toHaveTextContent("No one-time tasks yet.");expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});
it("opens the originating chat, reports active work and cancels an existing task",async()=>{
 m.get.mockResolvedValue({tasks:[task]});const select=vi.fn();const active=vi.fn();render(<AgentTaskPanel userId="owner" onSelectConversation={select} onChanged={vi.fn()} onActiveConversations={active}/>);
 fireEvent.click(await screen.findByText("Research"));expect(select).toHaveBeenCalledWith("chat");expect(active).toHaveBeenLastCalledWith(["chat"]);
 fireEvent.click(screen.getByText("cancel"));await waitFor(()=>expect(m.send).toHaveBeenCalledWith("/api/manager/tasks/task/cancel","POST"));expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});
it("ignores old owner polling and clears prior tasks on account change",async()=>{
 let complete!:(data:unknown)=>void;m.get.mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}));
 const props={onSelectConversation:vi.fn(),onChanged:vi.fn()};const view=render(<AgentTaskPanel userId="first" {...props}/>);
 view.rerender(<AgentTaskPanel userId="second" {...props}/>);
 await act(async()=>complete({tasks:[{...task,title:"Private old task"}]}));expect(screen.queryByText("Private old task")).not.toBeInTheDocument();
});
afterEach(()=>{cleanup();vi.useRealTimers();vi.restoreAllMocks();});
it("pauses idle polling on an inactive page and resumes without losing state",async()=>{
 vi.useFakeTimers();const props={userId:"owner",onSelectConversation:vi.fn(),onChanged:vi.fn()};
 const view=render(<AgentTaskPanel {...props}/>);await act(async()=>{});expect(m.get).toHaveBeenCalledTimes(1);
 view.rerender(<AgentTaskPanel {...props} active={false}/>);
 await act(async()=>{await vi.advanceTimersByTimeAsync(90_000);});expect(m.get).toHaveBeenCalledTimes(1);
 view.rerender(<AgentTaskPanel {...props} active/>);await act(async()=>{});expect(m.get).toHaveBeenCalledTimes(2);
});
it("pauses idle hidden polling but retains active-task completion callbacks",async()=>{
 vi.useFakeTimers();const hidden=vi.spyOn(document,"hidden","get").mockReturnValue(false);
 const changed=vi.fn();m.get.mockResolvedValueOnce({tasks:[task]}).mockResolvedValue({tasks:[{...task,status:"succeeded",updatedAt:"2026-11-10T00:01:00Z"}]});
 render(<AgentTaskPanel userId="owner" onSelectConversation={vi.fn()} onChanged={changed}/>);await act(async()=>{});
 hidden.mockReturnValue(true);await act(async()=>document.dispatchEvent(new Event("visibilitychange")));
 await act(async()=>{await vi.advanceTimersByTimeAsync(90_000);});
 expect(changed).toHaveBeenCalledWith("chat");expect(m.get).toHaveBeenCalledTimes(2);
 hidden.mockReturnValue(false);await act(async()=>document.dispatchEvent(new Event("visibilitychange")));expect(m.get).toHaveBeenCalledTimes(3);
});