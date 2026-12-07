import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks=vi.hoisted(()=>({recover:vi.fn(),auth:vi.fn()}));
vi.mock("@/lib/server/gmail-sender-recovery",async importOriginal=>({...(await importOriginal<typeof import("@/lib/server/gmail-sender-recovery")>()),recoverGmailSenderNames:mocks.recover}));
import {GmailSenderRecoveryBusyError,GmailSenderRecoveryRateLimitError} from "@/lib/server/gmail-sender-recovery";
vi.mock("@/lib/server/supabase-server",()=>({requireAuthenticatedUser:mocks.auth,authApiErrorResponse:()=>undefined}));
import {POST} from "./route";
const request=(body:unknown)=>new NextRequest("http://localhost/api/email/gmail-sender-recovery",{method:"POST",body:JSON.stringify(body)});
beforeEach(()=>{mocks.auth.mockResolvedValue({id:"signed-in-owner"});mocks.recover.mockReset().mockResolvedValue({updated:2,done:true});});
it("uses the authenticated owner and prevents cached results",async()=>{const result=await POST(request({}));expect(result.status).toBe(200);expect(result.headers.get("cache-control")).toBe("no-store");expect(mocks.recover).toHaveBeenCalledWith("signed-in-owner",{});});
it.each([{userId:"foreign"},{cursor:"bad"},{cutoff:"bad"},{cutoff:"2999-01-01"},[]])( "rejects malformed or foreign-owner input %j",async body=>{expect((await POST(request(body))).status).toBe(400);expect(mocks.recover).not.toHaveBeenCalled();});
it("does not run recovery without authentication",async()=>{mocks.auth.mockRejectedValue(new Error("Unauthorized"));expect((await POST(request({}))).status).not.toBe(200);expect(mocks.recover).not.toHaveBeenCalled();});

it("returns a resumable provider cooldown without exposing provider details",async()=>{mocks.recover.mockRejectedValue(new GmailSenderRecoveryRateLimitError(60_000));const result=await POST(request({}));expect(result.status).toBe(429);expect(await result.json()).toMatchObject({retryAfterMs:60_000});});

it("returns a resumable wait when normal Gmail sync owns the mailbox lease",async()=>{mocks.recover.mockRejectedValue(new GmailSenderRecoveryBusyError());const result=await POST(request({}));expect(result.status).toBe(429);expect(await result.json()).toMatchObject({retryAfterMs:30_000});});
