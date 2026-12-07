import {it,expect,vi,beforeEach} from "vitest";
import {hydrateSentFollowUpContext} from "./email-sent-follow-up-context";
import type {SupabaseLike} from "./email-triage-types";
const mocks=vi.hoisted(()=>({load:vi.fn(),token:vi.fn()}));
vi.mock("./mail-accounts",()=>({loadMailAccount:mocks.load,mailAccessToken:mocks.token}));
beforeEach(()=>{vi.clearAllMocks();mocks.load.mockResolvedValue({provider:"gmail"});mocks.token.mockResolvedValue("fixture-token");});
it("hydrates exact Gmail metadata only on the owned outgoing draft projection",async()=>{
 const update=vi.fn(),eq=vi.fn(),rpc=vi.fn().mockResolvedValue({error:null});
 const q={select:()=>q,eq,maybeSingle:async()=>({data:{direction:"outgoing",provider:"gmail",outgoing_draft_id:"draft",message_id:"",gmail_thread_id:null}}),update,is:async()=>({error:null})};eq.mockReturnValue(q);update.mockReturnValue(q);
 const fetchMock=vi.fn().mockResolvedValue(Response.json({threadId:"exact-thread",payload:{headers:[{name:"Message-ID",value:"<sent@example.com>"}]}}));vi.stubGlobal("fetch",fetchMock);
 expect(await hydrateSentFollowUpContext("owner","source","draft","account","native-id",{from:()=>q,rpc} as unknown as SupabaseLike)).toBe(true);
 expect(fetchMock.mock.calls[0][0]).toContain("/native-id?format=metadata");
 expect(update).toHaveBeenCalledWith({gmail_thread_id:"exact-thread",message_id:"<sent@example.com>"});
 expect(eq).toHaveBeenCalledWith("user_id","owner");expect(eq).toHaveBeenCalledWith("outgoing_draft_id","draft");
 expect(rpc).toHaveBeenCalledWith("om_reconcile_email_follow_up",{p_user_id:"owner",p_message_id:"source"});vi.unstubAllGlobals();
});
it("does not fetch or change an incoming source returned for an existing plan",async()=>{
 const fetchMock=vi.fn();vi.stubGlobal("fetch",fetchMock);const q={select:()=>q,eq:()=>q,maybeSingle:async()=>({data:{direction:"incoming",outgoing_draft_id:null}})};
 expect(await hydrateSentFollowUpContext("owner","source","draft","account","native-id",{from:()=>q} as unknown as SupabaseLike)).toBe(false);
 expect(fetchMock).not.toHaveBeenCalled();vi.unstubAllGlobals();
});
