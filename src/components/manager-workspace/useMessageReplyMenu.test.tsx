import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useMessageReplyMenu } from "./useMessageReplyMenu";
vi.mock("next-intl",()=>({useTranslations:()=> (key:string)=>key}));
afterEach(cleanup);
function Message({label,onReply=()=>{}}:{label:string;onReply?:()=>void}) { const menu=useMessageReplyMenu(onReply,false);return <article data-testid={label} onContextMenu={menu.onContextMenu} onKeyDown={menu.onKeyDown}>{label}{menu.controls}</article>; }
it("opens at pointer coordinates in a portal and replaces another message menu",()=>{
 const {container}=render(<><Message label="one"/><Message label="two"/></>);
 fireEvent.contextMenu(screen.getByTestId("one"),{clientX:160,clientY:200});
 expect(screen.getByRole("menu")).toHaveStyle({left:"160px",top:"200px"});expect(container.contains(screen.getByRole("menu"))).toBe(false);
 fireEvent.contextMenu(screen.getByTestId("two"),{clientX:80,clientY:100});
 expect(screen.getAllByRole("menu")).toHaveLength(1);expect(screen.getByRole("menu")).toHaveStyle({left:"80px",top:"100px"});
});
it("clamps coordinates and dismisses on scroll, resize, Tab and outside click",()=>{
 render(<Message label="one"/>);const open=()=>fireEvent.contextMenu(screen.getByTestId("one"),{clientX:99999,clientY:99999});
 open();expect(screen.getByRole("menu")).toHaveStyle({left:`${window.innerWidth-8}px`,top:`${window.innerHeight-8}px`});
 for(const dismiss of [()=>fireEvent.scroll(window),()=>fireEvent.resize(window),()=>fireEvent.keyDown(document,{key:"Tab"}),()=>fireEvent.pointerDown(document.body)]){open();dismiss();expect(screen.queryByRole("menu")).toBeNull();}
});
it("opens from keyboard, restores trigger focus on Escape and lets Reply focus the composer",()=>{
 const reply=vi.fn();render(<Message label="one" onReply={reply}/>);
 const trigger=screen.getByRole("button");trigger.focus();fireEvent.keyDown(trigger,{key:"F10",shiftKey:true});expect(screen.getByRole("menuitem")).toHaveFocus();
 fireEvent.keyDown(document,{key:"Escape"});expect(trigger).toHaveFocus();
 fireEvent.click(trigger);fireEvent.click(screen.getByRole("menuitem"));expect(reply).toHaveBeenCalledOnce();expect(screen.queryByRole("menu")).toBeNull();
});
