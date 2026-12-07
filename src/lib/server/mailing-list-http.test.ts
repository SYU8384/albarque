import {beforeEach,describe,it,expect,vi} from "vitest";
import {EventEmitter} from "node:events";
const mocks=vi.hoisted(()=>({lookup:vi.fn(),request:vi.fn()}));
vi.mock("node:dns/promises",()=>({lookup:mocks.lookup,default:{lookup:mocks.lookup}}));
vi.mock("node:https",()=>({request:mocks.request,default:{request:mocks.request}}));
import {postOneClick} from "./mailing-list-http";
describe("one-click HTTP boundary",()=>{
 beforeEach(()=>{vi.clearAllMocks();mocks.lookup.mockResolvedValue([{address:"93.184.216.34",family:4}]);});
 it.each(["127.0.0.1","10.0.0.1","169.254.169.254","::1","::ffff:127.0.0.1"])("rejects private destination %s",async address=>{
  mocks.lookup.mockResolvedValue([{address,family:address.includes(":")?6:4}]);
  expect(await postOneClick("https://example.com/leave")).toEqual({status:"failed",reason:"destination"});expect(mocks.request).not.toHaveBeenCalled();
 });
 it.each([["https://example.com",200,"request_sent"],["https://example.com",302,"failed"],["https://example.com",500,"unknown"]])("sends only the standard body and does not follow redirects %s %s",async(url,status,outcome)=>{
  const request=new EventEmitter() as EventEmitter&{end:ReturnType<typeof vi.fn>;destroy:ReturnType<typeof vi.fn>};
  request.end=vi.fn(()=>{queueMicrotask(()=>{request.emit("finish");const callback=mocks.request.mock.calls[0][2];callback({statusCode:status,destroy:()=>{}});request.emit("close");});});request.destroy=vi.fn();
  mocks.request.mockReturnValue(request);
  expect(await postOneClick(String(url))).toEqual(outcome==="request_sent"?{status:outcome}:{status:outcome,reason:"http",httpStatus:status});
  const options=mocks.request.mock.calls[0][1];expect(options.headers["content-type"]).toBe("application/x-www-form-urlencoded");
  expect(request.end).toHaveBeenCalledWith("List-Unsubscribe=One-Click");
  const callback=vi.fn();options.lookup("example.com",{},callback);expect(callback).toHaveBeenCalledWith(null,"93.184.216.34",4);options.lookup("example.com",{all:true},callback);expect(callback).toHaveBeenLastCalledWith(null,[{address:"93.184.216.34",family:4}]);expect(options.servername).toBe("example.com");expect(mocks.request).toHaveBeenCalledTimes(1);
 });
 it.each([false,true])("records ambiguous delivery after transmission=%s",async transmitted=>{
  const request=new EventEmitter() as EventEmitter&{end:ReturnType<typeof vi.fn>;destroy:ReturnType<typeof vi.fn>};
  request.end=vi.fn(()=>queueMicrotask(()=>{if(transmitted)request.emit("finish");request.emit("error",new Error("socket"));request.emit("close");}));request.destroy=vi.fn();mocks.request.mockReturnValue(request);
  expect(await postOneClick("https://example.com")).toEqual({status:transmitted?"unknown":"failed",reason:"connection"});
 });
});
