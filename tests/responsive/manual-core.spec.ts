import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
const css = readFileSync("src/app/globals.css", "utf8") + readFileSync("src/components/manager-workspace/notes-workspace.css", "utf8");
let bundle: string;

test.beforeAll(async () => {
  const built = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import React from "react"; import {createRoot} from "react-dom/client"; import {NextIntlClientProvider} from "next-intl";
      import {NotesWorkspace} from "./src/components/manager-workspace/NotesWorkspace";
      import {ManagerWorkspaceContext} from "./src/components/manager-workspace/ManagerWorkspaceProvider";
      import {AiFeatureNotice} from "./src/components/manager-workspace/AiFeatureNotice";
      import en from "./messages/en.json";
      function Fixture(){
        const [notes,setNotes]=React.useState(()=>JSON.parse(localStorage.getItem("manual-notes")||"[]"));
        const [active,setActiveNoteId]=React.useState();
        const manager={userId:"manual-fixture",workspace:{notes,noteFolders:[]},activeNote:notes.find(note=>note.id===active),setActiveNoteId,persistWorkspaceMutation:async action=>{
          window.manualActions=(window.manualActions||[]).concat(action);
          let result={appliedRefs:[]};
          let next;
          if(action.action==="update_note_trust")next=notes.map(note=>note.id===action.noteId?{...note,trustState:action.trustState}:note);
          else if(action.action==="apply"&&action.mutation.kind==="create_note"){
            const m=action.mutation;const id=crypto.randomUUID();
            next=[...notes,{...m,id,trustState:"working",frontmatter:{},tags:[],sourceRefs:[],updatedAt:"2026-11-10"}];
            result.appliedRefs=[{objectType:"note",objectId:id}];
          }else if(action.action==="apply"&&action.mutation.kind==="update_note")next=notes.map(note=>note.id===action.mutation.noteId?{...note,...action.mutation.patch}:note);
          else throw Error("Unexpected manual operation");
          localStorage.setItem("manual-notes",JSON.stringify(next));setNotes(next);return result;
        }};
        return <NextIntlClientProvider locale="en" messages={en}><ManagerWorkspaceContext.Provider value={manager}><main style={{maxWidth:900,padding:16,margin:"auto"}}><AiFeatureNotice ai={{permitted:false,runtimeAvailable:false,available:false,reason:"upgrade_required"}}/><NotesWorkspace notes={notes.filter(note=>note.trustState!=="archived")}/></main></ManagerWorkspaceContext.Provider></NextIntlClientProvider>;
      }
      createRoot(document.getElementById("root")).render(<Fixture/>);
    ` },
    bundle: true, write: false, platform: "browser", jsx: "automatic",
    loader: { ".css": "empty", ".module.css": "empty" }, define: { "process.env.NODE_ENV": '"production"', "process.env":"{}" },
    plugins: [{ name: "manual-workspace-fixture", setup(build) {
      build.onLoad({filter:/ManagerWorkspaceProvider\.tsx$/}, () => ({ loader:"tsx", contents:'import React from "react";export const ManagerWorkspaceContext=React.createContext(null);export const useManagerWorkspace=()=>React.useContext(ManagerWorkspaceContext);' }));
    }}]
  });
  bundle = built.outputFiles[0].text;
});
for (const width of [390,1280]) test(`free notes create/edit/archive/undo and reload at ${width}px`, async ({page}, info) => {
  const unexpected: string[]=[], errors:string[]=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.route("**/*", route => {
    if(route.request().isNavigationRequest()) return route.fulfill({contentType:"text/html",body:`<style>${css}</style><div id="root"></div>`});
    unexpected.push(route.request().url());return route.abort();
  });
  await page.setViewportSize({width,height:1000});
  await page.goto("https://manual.albarque.test/"); await page.addScriptTag({content:bundle});
  await expect(page.getByText("Manual features are free.",{exact:false})).toBeVisible();
  await page.getByRole("button",{name:"New note",exact:true}).click();
  await page.getByLabel("Title",{exact:true}).fill("Research memo");
  await page.getByRole("dialog",{name:"New note",exact:true}).getByRole("button",{name:"Create",exact:true}).click();
  const body="A manual note without AI. ".repeat(25);
  let editor=page.getByRole("region",{name:"Research memo",exact:true});
  await editor.getByRole("button",{name:"Source",exact:true}).click();
  await editor.getByRole("textbox",{name:"Source",exact:true}).fill(body);
  await editor.getByRole("button",{name:"Save",exact:true}).click();
  await expect(editor.getByRole("button",{name:"Saved",exact:true})).toBeDisabled();
  if (width === 390) await page.getByRole("button", { name: "Browse notes", exact: true }).click();
  await page.getByRole("button",{name:"Research memo",exact:true}).click({button:"right"});
  await page.getByRole("menuitem",{name:"Rename",exact:true}).click();
  await page.getByLabel("Title",{exact:true}).fill("Edited memo");
  await page.getByRole("dialog",{name:"Rename",exact:true}).getByRole("button",{name:"Rename",exact:true}).click();
  await page.reload(); await page.addScriptTag({content:bundle});
  await expect(page.getByRole("heading",{name:"Edited memo",exact:true})).toBeVisible();
  editor=page.getByRole("region",{name:"Edited memo",exact:true});
  await expect(editor).toContainText(body.trim());
  if (width === 390) await page.getByRole("button", { name: "Browse notes", exact: true }).click();
  await page.getByRole("button",{name:"Edited memo",exact:true}).click({button:"right"});
  await page.getByRole("menuitem",{name:"Delete note",exact:true}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Delete",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Edited memo",exact:true})).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem("manual-notes")!)[0].trustState)).toBe("archived");
  await page.getByRole("button",{name:"Actions for All notes",exact:true}).click();
  await page.getByRole("menuitem",{name:"Undo",exact:true}).click();
  if (width === 390) await page.getByRole("button", { name: "Edited memo", exact: true }).click();
  await expect(page.getByRole("heading",{name:"Edited memo",exact:true})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem("manual-notes")!)[0])).toMatchObject({title:"Edited memo",bodyMd:body,trustState:"working"});
  await page.reload();await page.addScriptTag({content:bundle});
  await expect(page.getByRole("region",{name:"Edited memo",exact:true})).toContainText(body.trim());
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  expect(unexpected).toEqual([]);expect(errors).toEqual([]);
  await page.screenshot({path:info.outputPath("manual-notes.png"),fullPage:true});
});