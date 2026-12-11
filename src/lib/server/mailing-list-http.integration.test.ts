// @vitest-environment node
import {afterAll,beforeAll,describe,it,expect,vi} from "vitest";
import {readFileSync} from "node:fs";
import type {Server} from "node:https";
const fixture=vi.hoisted(()=>({port:0,bodies:[] as string[]}));
vi.mock("node:dns/promises",async original=>({...await original<typeof import("node:dns/promises")>(),lookup:async()=>[{address:"127.0.0.1",family:4}]}));
// Destination authorization is covered by mailing-list-http.test.ts. This fixture
// uses loopback to exercise the real Node DNS callback and socket/TLS path.
vi.mock("./mail-network",()=>({isPublicMailAddress:()=>true}));
vi.mock("node:https",async original=>{
 const actual=await original<typeof import("node:https")>();
 // Reviewed: test against a local HTTPS server with a self-signed certificate.
 // nosemgrep: bypass-tls-verification
 return {...actual,request:(_url:unknown,options:Record<string,unknown>,callback:unknown)=>actual.request("https://sender.example.invalid:"+fixture.port,{...options,servername:"localhost",rejectUnauthorized:false},callback as (r:import("node:http").IncomingMessage)=>void)};
});
import {createServer} from "node:https";
import {postOneClick} from "./mailing-list-http";
let server:Server;
beforeAll(async()=>{
 server=createServer({key:readFileSync("tests/fixtures/mailing-list-test-key.pem"),cert:readFileSync("tests/fixtures/mailing-list-test-cert.pem")},(req,res)=>{
  let body="";req.on("data",chunk=>body+=chunk);req.on("end",()=>{fixture.bodies.push(body);expect(req.method).toBe("POST");expect(req.headers["content-type"]).toBe("application/x-www-form-urlencoded");res.writeHead(204);res.end();});
 });
 await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",()=>{fixture.port=(server.address() as {port:number}).port;resolve();}));
});
afterAll(async()=>{if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));});
describe("controlled unsubscribe endpoint",()=>{
 it("delivers exactly one standards-compliant request to a controlled TLS receiver",async()=>{
  expect(await postOneClick("https://sender.example.invalid/leave")).toEqual({status:"request_sent"});expect(fixture.bodies).toEqual(["List-Unsubscribe=One-Click"]);
 });
});
