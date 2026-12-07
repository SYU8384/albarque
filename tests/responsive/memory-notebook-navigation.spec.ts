import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
const css=readFileSync('src/app/globals.css','utf8');
for(const locale of ['en','zh-CN'])for(const width of [390,1280])for(const theme of ['light','dark']){
 test('integrated notebook navigation '+locale+' '+width+' '+theme,async({page},info)=>{
  const source=[
   'import React from "react";import{createRoot}from"react-dom/client";import{NextIntlClientProvider}from"next-intl";',
   'import{MemoryNotebook}from"./src/components/manager-workspace/MemoryNotebook";import messages from"./messages/'+locale+'.json";',
   'const entries=Array.from({length:30},(_,i)=>({id:"entry-"+i,topicTitle:i===0?"Original advising record":"Original record "+i,bodyMd:i===0?"Main supervisor is Professor A. Sub-advisor is Professor B. Seminars take place on Thursday in fall 2026.":"Current facts for Topic "+i+". "+"Retained source context. ".repeat(10),revision:1,section:"durable_memory",status:"active",firstObservedAt:"2026-01-01",sourceLabel:"Verified source"}));',
   'const groups=entries.map((e,i)=>({id:"study-"+i,title:i===0?"Hollin studies":"Topic "+i,position:i,manual:true}));',
   'const notebook={revision:1,groups,members:entries.map((e,i)=>({entryId:e.id,groupId:groups[i].id,revision:1})),presentations:entries.map((e,i)=>({key:e.id,notebookRevision:1,sources:[{id:e.id,revision:1}],groups:[{id:groups[i].id,title:groups[i].title,sections:(i===0?["Supervisor","Sub-advisor","Seminars"]:["Overview"]).map((title,j)=>({id:"section-"+j,title,claims:[{text:i===0?["Main supervisor: Professor A.","Sub-advisor: Professor B.","Thursday seminars, fall 2026."][j]:e.bodyMd,evidence:[{entryId:e.id,quote:e.bodyMd}]}]}))}]}))};',
   'groups[0].manual=false;groups[1].manual=false;notebook.presentations[0].sources.push({id:entries[1].id,revision:1});notebook.presentations[0].groups[0].sections.push({id:"related-context",title:"Related context",claims:[{text:entries[1].bodyMd,evidence:[{entryId:entries[1].id,quote:entries[1].bodyMd}]}]});notebook.presentations.splice(1,1);',
   'const root=createRoot(document.getElementById("root"));window.refreshNotebook=()=>root.render(<NextIntlClientProvider locale="'+locale+'" messages={messages}><MemoryNotebook userId="fixture-owner" entries={[...entries]} notebook={{...notebook}} busy={false} automaticEntryIds={[]} highlightedEntryIds={[]} onPatch={async()=>{}} onReload={async()=>{}}/></NextIntlClientProvider>);window.refreshNotebook();'
  ].join('\n');
  const result=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:source},bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"','process.env':'{}'}});
  const html='<html data-theme="'+theme+'"><style>'+css+'</style><body><div style="height:740px;max-width:1100px;margin:auto;display:flex;flex-direction:column"><div class="om-main-header om-memory-page-header"><div><div class="om-main-header-eyebrow">Knowledge</div><h1 class="om-main-header-title">'+(locale==='en'?'Memory':'记忆')+'</h1></div><div class="om-main-header-spacer"></div><div class="om-main-header-actions"><span class="om-page-help"><button class="om-page-help-trigger" aria-label="Help">?</button></span></div></div><main class="om-main-scroll" style="min-height:0" id="root"></main></div><script>'+result.outputFiles[0].text+'</script></body></html>';
  await page.route('https://notebook.test/**',route=>route.fulfill({contentType:'text/html',body:html}));
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.setViewportSize({width,height:760});await page.emulateMedia({reducedMotion:'reduce'});await page.goto('https://notebook.test/');
  await expect(page.getByRole('heading',{name:'Hollin studies',exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Original advising record',exact:true})).toBeHidden();
  const contentsName=locale==='en'?'Contents':'目录';
  if(width===1280){
   const toc=page.locator('.om-notebook-contents .om-notebook-toc');
   expect(await toc.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
   await toc.evaluate(el=>el.scrollTop=130);
   await page.locator('.om-main-scroll').evaluate(el=>el.scrollTop=180);
   expect(await toc.evaluate(el=>el.scrollTop)).toBe(130);
   await toc.evaluate(el=>el.scrollTop=el.scrollHeight);await toc.hover();
   const beforeWheel=await page.locator('.om-main-scroll').evaluate(el=>el.scrollTop);
   await page.mouse.wheel(0,600);
   await expect.poll(()=>page.locator('.om-main-scroll').evaluate(el=>el.scrollTop)).toBe(beforeWheel);
   await toc.evaluate(el=>el.scrollTop=130);
   const target=toc.locator('a[href="#memory-group-study-6"]');
   await target.scrollIntoViewIfNeeded();const before=await toc.evaluate(el=>el.scrollTop);
   const box=await target.boundingBox();if(!box)throw Error('Visible contents title missing');
   await page.mouse.click(box.x+box.width/2,box.y+box.height/2);await expect(page.locator('#memory-group-study-6')).toBeFocused();
   expect(await toc.evaluate(el=>el.scrollTop)).toBe(before);
   expect(await page.locator('.om-main-scroll').evaluate(el=>el.scrollTop)).toBeGreaterThan(500);
   const toggle=toc.getByRole('button',{name:locale==='en'?'Expand Topic 6':'展开Topic 6'});
   const reading=await page.locator('.om-main-scroll').evaluate(el=>el.scrollTop);
   await toggle.click();expect(await page.locator('.om-main-scroll').evaluate(el=>el.scrollTop)).toBe(reading);
   await page.evaluate(()=>(window as unknown as {refreshNotebook:()=>void}).refreshNotebook());
   await expect(toc.getByRole('button',{name:locale==='en'?'Collapse Topic 6':'折叠Topic 6'})).toHaveAttribute('aria-expanded','true');
   await page.reload();await expect(toc.getByRole('button',{name:locale==='en'?'Collapse Topic 6':'折叠Topic 6'})).toHaveAttribute('aria-expanded','true');
   await expect(page.locator('#memory-group-study-6')).toBeFocused();
   await toc.evaluate(el=>el.scrollTop=150);
   const search=page.getByRole('searchbox');await search.fill('Topic 21');await expect(toc.getByRole('link',{name:'Original record 21',exact:true})).toBeVisible();await search.fill('');
   await expect.poll(()=>toc.evaluate(el=>el.scrollTop)).toBe(150);
  }else{
   const header=page.locator('.om-memory-page-header'),help=page.getByRole('button',{name:'Help',exact:true});
   const compactHeight=await header.evaluate(el=>el.getBoundingClientRect().height);
   expect(compactHeight).toBeLessThanOrEqual(56);
   expect(await help.evaluate(el=>el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
   expect(await header.evaluate(el=>{const title=el.querySelector('h1')!.getBoundingClientRect(),button=el.querySelector('button')!.getBoundingClientRect();return Math.abs((title.top+title.bottom-button.top-button.bottom)/2);})).toBeLessThan(2);
   const trigger=page.getByRole('button',{name:contentsName,exact:true});
   const reading=page.locator('.om-main-scroll'),toolbar=page.locator('.om-notebook-toolbar');
   for(const top of [1400,600,2000]) {
    await reading.evaluate((el,position)=>el.scrollTop=position,top);
    await expect.poll(()=>toolbar.evaluate(el=>Math.abs(el.getBoundingClientRect().top-el.closest('.om-main-scroll')!.getBoundingClientRect().top-parseFloat(getComputedStyle(el.closest('.om-main-scroll')!).paddingTop)))).toBeLessThan(2);
    const bar=await toolbar.boundingBox(),search=await page.getByRole('searchbox').boundingBox();
    expect(bar && search && search.y>=bar.y && search.y+search.height<=bar.y+bar.height).toBeTruthy();
   }
   await page.emulateMedia({reducedMotion:'no-preference'});
   await trigger.click();
   await expect(page.getByRole('dialog')).toBeVisible();
   const close=page.getByRole('dialog').getByRole('button',{name:locale==='en'?'Close':'关闭',exact:true});
   await close.focus();await page.keyboard.press('Shift+Tab');
   await expect(page.getByRole('dialog').locator('a[href="#memory-group-study-29"]')).toBeFocused();
   await page.keyboard.press('Tab');await expect(close).toBeFocused();
   await page.keyboard.press('Escape');await expect(trigger).toBeFocused();
   await trigger.click();const toc=page.getByRole('dialog').getByRole('navigation');
   expect(await toc.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
   await toc.getByRole('button',{name:locale==='en'?'Expand Hollin studies':'展开Hollin studies'}).click();
   await toc.getByRole('link',{name:'Sub-advisor',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);
   await expect(page.locator('#memory-overview-study-0--section-1')).toBeFocused();
   await expect.poll(()=>page.locator('#memory-overview-study-0--section-1').evaluate(el=>el.getBoundingClientRect().top-document.querySelector('.om-notebook-toolbar')!.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(12);
   const search=page.getByRole('searchbox');await search.fill('Topic 21');await expect(search).toHaveValue('Topic 21');await search.fill('');
   await expect.poll(()=>toolbar.evaluate(el=>Math.abs(el.getBoundingClientRect().top-el.closest('.om-main-scroll')!.getBoundingClientRect().top-parseFloat(getComputedStyle(el.closest('.om-main-scroll')!).paddingTop)))).toBeLessThan(2);
   await page.emulateMedia({reducedMotion:'reduce'});

  }
  await page.goto('https://notebook.test/?memoryEntry=entry-0');
  await expect(page.locator('#memory-topic-entry-0 .om-memory-markdown')).toBeVisible();
  await expect(page.locator('#memory-topic-entry-0')).toBeFocused();
  await expect.poll(()=>page.url()).toBe('https://notebook.test/#memory-topic-entry-0');
  await page.goto('https://notebook.test/#memory-group-study-1');await expect(page.locator('#memory-group-study-1')).toBeFocused();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({path:info.outputPath('integrated-notebook.png'),fullPage:true});expect(errors).toEqual([]);
 });
}
