import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
const css=readFileSync("src/app/globals.css","utf8");
for(const width of [360,393,1280]){
 test("Work suggestion controls fit at "+width+"px",async({page})=>{
  await page.setViewportSize({width,height:900});
  await page.setContent(`<style>${css}</style><main class="om-commitment-desk"><section class="om-commitment-suggestions"><header class="om-commitment-section-header"><h2>Suggestions</h2><button>Suggestion settings</button></header><div class="om-work-suggestion-tabs"><button aria-selected="true">Updates 5</button><button>Worth considering 8</button></div><nav class="om-work-suggestion-filters"><button>All</button><button>A very long custom category name</button><button>研究のプロジェクト</button></nav><div class="om-work-suggestion-settings"><label>A very long custom category name<select><option>Personal actions only</option></select></label><label>Exact sender address<input type="email"></label><button>Suppress sender</button></div><div class="om-commitment-suggestion-rail"><article class="om-commitment-suggestion-card om-suggestion-consider"><h3>Research application opportunity</h3><span class="om-chip">Opportunity</span><p>A relevant opportunity for your research.</p><details open><summary>Suggestion options</summary><div class="om-work-suggestion-menu"><button>Suppress this sender</button><button>Suppress this email type</button></div></details></article></div></section></main>`);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  const select=page.locator("select");await expect(select).toBeVisible();
  const box=await select.boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(width);
  await page.screenshot({path:`/tmp/om-work-suggestions-${width}.png`,fullPage:true});
 });
}
