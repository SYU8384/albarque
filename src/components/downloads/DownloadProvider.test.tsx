import React from "react";
import { File as NodeFile } from "node:buffer";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { DownloadProvider, useDownload } from "./DownloadProvider";
import { ToastProvider } from "@/components/primitives/Toast";
import type { DesktopBridge } from "@/lib/downloads";
const safeFile = () => new NodeFile([new Uint8Array([137,80,78,71,13,10,26,10])], "photo.png", {type:"image/png"});
function Trigger(){ const start=useDownload(); return <button onClick={()=>start!("/api/email/messages/m/attachments/a","Paper.pdf")}>Download</button>; }
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.restoreAllMocks();});
describe("download notifications",()=>{
  it("waits for disk close before offering Open file and clears manually",async()=>{
    let close!:()=>void;
    const picker = vi.fn().mockResolvedValue({createWritable:async()=>({write:async()=>{},abort:async()=>{},close:()=>new Promise<void>(r=>{close=r;})}),getFile:async()=>safeFile()});
    vi.stubGlobal("showSaveFilePicker", picker);
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response("data",{headers:{"Content-Length":"4","Content-Disposition":"attachment; filename=Paper.pdf"}})));
    renderWithIntl(<ToastProvider><DownloadProvider userId="u1"><Trigger/></DownloadProvider></ToastProvider>);
    fireEvent.click(screen.getByText("Download"));
    expect(picker.mock.contexts[0]).toBe(window);
    await waitFor(()=>expect(close).toBeTypeOf("function"));
    expect(screen.queryByText("Downloaded")).not.toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow","99");
    await act(async()=>close());
    expect(await screen.findByText("Downloaded")).toBeVisible();
    expect(screen.getByText("photo.png")).toBeVisible();
    expect(screen.getByRole("button",{name:"photo.png"})).toBeVisible();
    expect(screen.queryByRole("button",{name:"Show in folder"})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button",{name:"Dismiss download"}));
    expect(screen.queryByText("photo.png")).not.toBeInTheDocument();
  });
  it("shows cancellation without a success state when the save dialog is cancelled",async()=>{
    vi.stubGlobal("showSaveFilePicker",vi.fn().mockRejectedValue(new DOMException("cancelled","AbortError")));
    const fetcher=vi.fn();vi.stubGlobal("fetch",fetcher);
    renderWithIntl(<DownloadProvider userId="u1"><Trigger/></DownloadProvider>);
    fireEvent.click(screen.getByText("Download"));
    expect(await screen.findByText("Download cancelled")).toBeVisible();expect(fetcher).not.toHaveBeenCalled();
  });
  it("requests Windows Save As for both attachment links and shared download calls", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("AlbarqueDownloads/1");
    vi.stubGlobal("chrome", { webview: { postMessage: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() } });
    const anchors: HTMLAnchorElement[] = [];
    const nativeClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      anchors.push(this);
    });
    const href = "/api/email/messages/m/attachments/a";
    renderWithIntl(<DownloadProvider userId="u1">
      <a href={href} download="研究.xlsx">Attachment</a>
      <a href={href + "?disposition=inline"} onClick={event => event.preventDefault()}>Preview</a>
      <Trigger />
    </DownloadProvider>);

    fireEvent.click(screen.getByRole("link", { name: "Preview" }));
    expect(nativeClick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "Attachment" }));
    fireEvent.click(screen.getByRole("button", { name: "Download" }));

    expect(anchors.map(anchor => new URL(anchor.href).search)).toEqual(["?save_as=1", "?save_as=1"]);
    expect(anchors.map(anchor => anchor.download)).toEqual(["研究.xlsx", "Paper.pdf"]);
  });
  it("filters native messages by owner and sends only opaque IDs for file actions",async()=>{
    vi.useFakeTimers();
    let receive!: (event:MessageEvent)=>void;
    const post=vi.fn();
    const bridge:DesktopBridge={postMessage:post,addEventListener:(_n,cb)=>{receive=cb;},removeEventListener:vi.fn()};
    vi.spyOn(navigator,"userAgent","get").mockReturnValue("AlbarqueDownloads/1");
    vi.stubGlobal("chrome",{webview:bridge});
    const view=renderWithIntl(<ToastProvider><DownloadProvider userId="u1"><Trigger/></DownloadProvider></ToastProvider>);
    const send=(ownerId:string,id:string,state="completed")=>act(()=>receive(new MessageEvent("message",{data:{type:"download",ownerId,item:{id,filename:"Workbook.xlsx",state,received:4,total:4}}})));
    send("other","foreign");expect(screen.queryByText("Workbook.xlsx")).not.toBeInTheDocument();
    send("u1","opaque","downloading");
    expect(screen.queryByRole("button",{name:"Workbook.xlsx"})).not.toBeInTheDocument();
    send("u1","opaque");
    fireEvent.click(screen.getByRole("button",{name:"Workbook.xlsx"}));expect(post).toHaveBeenCalledWith({type:"downloads:open",id:"opaque"});
    fireEvent.click(screen.getByRole("button",{name:"Show in folder"}));expect(post).toHaveBeenCalledWith({type:"downloads:reveal",id:"opaque"});
    expect(document.querySelector(".om-notification-dock .om-download")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(3999); });
    expect(screen.getByRole("button", { name: "Workbook.xlsx" })).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByRole("button", { name: "Workbook.xlsx" })).not.toBeInTheDocument();
    expect(post).toHaveBeenCalledWith({ type: "downloads:dismiss", id: "opaque" });
    view.unmount();expect(post).toHaveBeenCalledWith({type:"downloads:clear",ownerId:"u1"});
  });
  it("collapses multiple native downloads without losing any and clears completed only",async()=>{
    let receive!: (e:MessageEvent)=>void;
    const post=vi.fn();
    vi.spyOn(navigator,"userAgent","get").mockReturnValue("AlbarqueDownloads/1");
    vi.stubGlobal("chrome",{webview:{postMessage:post,addEventListener:(_n:string,cb:typeof receive)=>{receive=cb},removeEventListener:vi.fn()}});
    renderWithIntl(<ToastProvider><DownloadProvider userId="u1"><Trigger/></DownloadProvider></ToastProvider>);
    for(let i=0;i<5;i++)act(()=>receive(new MessageEvent("message",{data:{type:"download",ownerId:"u1",item:{id:String(i),filename:"File"+i,state:i===0?"downloading":"completed",received:3}}})));
    expect(document.querySelectorAll(".om-download")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button",{name:"Show 2 more"}));expect(document.querySelectorAll(".om-download")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button",{name:"Clear completed"}));expect(screen.getByText("File0")).toBeVisible();expect(document.querySelectorAll(".om-download")).toHaveLength(1);
    expect(post).not.toHaveBeenCalledWith({type:"downloads:dismiss",id:"0"});
  });
  it("keeps visible cards in place when one of two downloads completes", () => {
    let receive!: (event: MessageEvent) => void;
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("AlbarqueDownloads/1");
    vi.stubGlobal("chrome", { webview: { postMessage: vi.fn(), addEventListener: (_: string, cb: typeof receive) => { receive = cb; }, removeEventListener: vi.fn() } });
    renderWithIntl(<DownloadProvider userId="u1"><Trigger /></DownloadProvider>);
    const send = (filename: string, state: string) => act(() => receive(new MessageEvent("message", {
      data: { type: "download", ownerId: "u1", item: { id: filename, filename, state, received: 4 } },
    })));
    const filenames = () => [...document.querySelectorAll(".om-download .om-notice-title")].map(title => title.textContent);

    send("First.pdf", "downloading");
    send("Second.pdf", "downloading");
    expect(filenames()).toEqual(["Second.pdf", "First.pdf"]);
    send("Second.pdf", "completed");
    expect(filenames()).toEqual(["Second.pdf", "First.pdf"]);
  });
  it("fades a cancelled download and dismisses it after the delay",async()=>{
    vi.useFakeTimers();
    let receive!: (e:MessageEvent)=>void;
    const post=vi.fn();
    vi.spyOn(navigator,"userAgent","get").mockReturnValue("AlbarqueDownloads/1");
    vi.stubGlobal("chrome",{webview:{postMessage:post,addEventListener:(_n:string,cb:typeof receive)=>{receive=cb},removeEventListener:vi.fn()}});
    renderWithIntl(<ToastProvider><DownloadProvider userId="u1"><Trigger/></DownloadProvider></ToastProvider>);
    const card=()=>document.querySelector(".om-download");
    act(()=>receive(new MessageEvent("message",{data:{type:"download",ownerId:"u1",item:{id:"n1",filename:"Paper.pdf",state:"cancelled",received:4,total:4}}})));
    expect(card()).toBeVisible();
    act(()=>{vi.advanceTimersByTime(3699);});
    expect(card()).toBeVisible();expect(card()).not.toHaveAttribute("data-fading");
    act(()=>{vi.advanceTimersByTime(1);});
    expect(card()).toHaveAttribute("data-fading","true");
    act(()=>{vi.advanceTimersByTime(300);});
    expect(card()).toBeNull();
    expect(post).toHaveBeenCalledWith({type:"downloads:dismiss",id:"n1"});
  });
  it.each(["cancelled", "completed"])("pauses the %s countdown while hovered", (state) => {
    vi.useFakeTimers();
    let receive!: (e:MessageEvent)=>void;
    vi.spyOn(navigator,"userAgent","get").mockReturnValue("AlbarqueDownloads/1");
    vi.stubGlobal("chrome",{webview:{postMessage:vi.fn(),addEventListener:(_n:string,cb:typeof receive)=>{receive=cb},removeEventListener:vi.fn()}});
    renderWithIntl(<ToastProvider><DownloadProvider userId="u1"><Trigger/></DownloadProvider></ToastProvider>);
    act(()=>receive(new MessageEvent("message",{data:{type:"download",ownerId:"u1",item:{id:"n1",filename:"Paper.pdf",state,received:4,total:4}}})));
    const card=()=>document.querySelector(".om-download");
    fireEvent.mouseEnter(card()!);
    act(()=>{vi.advanceTimersByTime(10000);});
    expect(card()).toBeVisible();
    fireEvent.mouseLeave(card()!);
    act(()=>{vi.advanceTimersByTime(3699);});
    expect(card()).toBeVisible();expect(card()).not.toHaveAttribute("data-fading");
    act(()=>{vi.advanceTimersByTime(301);});
    expect(card()).toBeNull();
  });
  it("keeps a failed download visible so its retry action stays available",async()=>{
    vi.useFakeTimers();
    let receive!: (e:MessageEvent)=>void;
    vi.spyOn(navigator,"userAgent","get").mockReturnValue("AlbarqueDownloads/1");
    vi.stubGlobal("chrome",{webview:{postMessage:vi.fn(),addEventListener:(_n:string,cb:typeof receive)=>{receive=cb},removeEventListener:vi.fn()}});
    renderWithIntl(<ToastProvider><DownloadProvider userId="u1"><Trigger/></DownloadProvider></ToastProvider>);
    act(()=>receive(new MessageEvent("message",{data:{type:"download",ownerId:"u1",item:{id:"n1",filename:"Paper.pdf",state:"failed",received:4,total:4,retryable:true}}})));
    act(()=>{vi.advanceTimersByTime(20000);});
    expect(screen.getByText("Download interrupted. Please try again.")).toBeVisible();
    expect(screen.getByRole("button",{name:"Retry download"})).toBeVisible();
  });
});

it("reports browser handoff honestly and releases retained URLs on logout",async()=>{
 vi.stubGlobal("showSaveFilePicker",undefined);
 vi.spyOn(HTMLAnchorElement.prototype,"click").mockImplementation(()=>{});
 const revoke=vi.fn();vi.stubGlobal("URL",class extends URL {static createObjectURL=vi.fn(()=>"blob:http://localhost/saved");static revokeObjectURL=revoke;});
 vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response("data",{headers:{"Content-Disposition":"attachment; filename=Paper.pdf"}})));
 const view=renderWithIntl(<DownloadProvider userId="u1"><Trigger/></DownloadProvider>);
 fireEvent.click(screen.getByText("Download"));
 expect(await screen.findByText("Sent to browser downloads")).toBeVisible();
 expect(screen.queryByText("Downloaded")).not.toBeInTheDocument();
 expect(screen.queryByRole("button",{name:"Paper.pdf"})).not.toBeInTheDocument();
 view.unmount();expect(revoke).toHaveBeenCalledWith("blob:http://localhost/saved");
});
it("does not save a login/error document as an attachment",async()=>{
 const writable=vi.fn();vi.stubGlobal("showSaveFilePicker",vi.fn().mockResolvedValue({createWritable:writable}));
 vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response("<html>Sign in</html>")));
 renderWithIntl(<DownloadProvider userId="u1"><Trigger/></DownloadProvider>);
 fireEvent.click(screen.getByText("Download"));
 expect(await screen.findByText("Download interrupted. Please try again.")).toBeVisible();
 expect(writable).not.toHaveBeenCalled();
});
