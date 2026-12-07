import {expect,it} from "vitest";
import JSZip from "jszip";
import {OfficeXmlTooLarge,readOfficeXml} from "./bounded-office-xml";

it("stops highly compressed document XML when inflated bytes exceed the limit",async()=>{
 const zip = new JSZip();
 zip.file("document.xml","日".repeat(20000));
 const packed = await zip.generateAsync({type:"uint8array",compression:"DEFLATE"});
 expect(packed.length).toBeLessThan(1024);
 const entry=(await JSZip.loadAsync(packed)).file("document.xml");
 await expect(readOfficeXml(entry,1024)).rejects.toBeInstanceOf(OfficeXmlTooLarge);
 expect(await readOfficeXml(entry,60000)).toBe("日".repeat(20000));
});
