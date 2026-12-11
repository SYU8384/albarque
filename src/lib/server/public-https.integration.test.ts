// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { Server } from "node:https";
const fixture=vi.hoisted(()=>({port:0,hits:0}));
vi.mock("node:dns/promises",()=>({lookup:async()=>[{address:"127.0.0.1",family:4}]}));
// Address authorization is tested separately; this receiver checks the real pinned
// DNS callback and socket path without contacting any external destination.
vi.mock("./mail-network",()=>({isPublicMailAddress:()=>true}));
// Reviewed: test against a local HTTPS server with a self-signed certificate.
// nosemgrep: bypass-tls-verification
vi.mock("node:https",async original=>{const actual=await original<typeof import("node:https")>();return {...actual,request:(_url:unknown,options:Record<string,unknown>,callback:unknown)=>actual.request("https://proof.example:"+fixture.port,{...options,servername:"localhost",rejectUnauthorized:false},callback as (r:import("node:http").IncomingMessage)=>void)};});
import {createServer} from "node:https";
import {readPublicHttps} from "./public-https";
let server:Server;
beforeAll(async()=>{server=createServer({key:readFileSync("tests/fixtures/mailing-list-test-key.pem"),cert:readFileSync("tests/fixtures/mailing-list-test-cert.pem")},(_req,res)=>{fixture.hits++;res.writeHead(200,{"content-type":"text/plain"});res.end("controlled proof");});await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",()=>{fixture.port=(server.address() as {port:number}).port;resolve();}));});
afterAll(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));});
it("reads only from a controlled socket using the actual pinned lookup contract",async()=>{expect(await(await readPublicHttps("https://proof.example/")).text()).toBe("controlled proof");expect(fixture.hits).toBe(1);});
