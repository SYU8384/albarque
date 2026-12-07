import {expect,it} from "vitest";
import {updateLinkUrl,updateLinkCanFetch,validUpdateRelatedLinks} from "./updates-related-links";
import {extractUpdateLinkCandidates} from "./server/updates-link-candidates";
it.each(["javascript:alert(1)","data:text/html,hello","file:///etc/passwd","https://user:pass@vercel.com","http://10.0.0.1","http://[::1]","https://localhost/internal","https://localhost./private","https://server.local./private","https://foo.local/private","https://good.com:3000/", "https://good.com/unsubscribe", "https://good.com/pixel.gif"])("rejects unsafe or irrelevant destination %s",url=>expect(updateLinkUrl(url)).toBeUndefined());
it("removes marketing parameters while preserving destination query identifiers",()=>{
 expect(updateLinkUrl("https://delivery.com/track?number=123&utm_source=email&gclid=abc")).toBe("https://delivery.com/track?number=123");
 expect(updateLinkCanFetch("https://delivery.com/track?number=123")).toBe(false);
 expect(updateLinkCanFetch("https://delivery.com/magic/abc")).toBe(false);
 expect(updateLinkCanFetch("https://delivery.com/help")).toBe(true);
});
it("extracts program and venue anchors, deduplicates plain URLs and ignores scripts/images/unsubscribe",()=>{
 const candidates=extractUpdateLinkCandidates([{type:"calendar",id:"event",version:"v",title:"Conference",text:"https://conference.org/program?utm_source=email",html:'<a href="https://conference.org/program">Final program</a><a href="https://conference.org/access">Venue directions</a><a href="https://conference.org/preferences">Unsubscribe</a><img src="https://conference.org/pixel"><script>https://evil.com</script>'}]);
 expect(candidates.map(c=>c.title)).toEqual(["Final program","Venue directions"]);expect(candidates.every(c=>c.sourceId==="event"&&c.sourceVersion==="v")).toBe(true);
});
it("does not trust malformed persisted link metadata",()=>{
 expect(validUpdateRelatedLinks([{url:"https://vercel.com/docs",label:"Help",placement:"nextStep"}])).toEqual([]);
});
