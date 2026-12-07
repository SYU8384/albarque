import { afterEach,beforeEach,expect,it,vi } from "vitest";
const m=vi.hoisted(()=>({read:vi.fn(),route:vi.fn(),db:{}}));
vi.mock("./calendar-analysis-events",()=>({readAnalysisEvent:m.read}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:()=>m.db}));
vi.mock("./updates-routes",()=>({updateRouteEstimate:m.route}));
import { checkCalendarTransport } from "./calendar-transport";
const first={id:"a",version:"v",title:"A",startsAt:"2026-11-10T09:00:00Z",endsAt:"2026-11-10T10:00:00Z",location:"Tokyo Station",notes:"Finish estimated",allDay:false};
const second={...first,id:"b",startsAt:"2026-11-10T10:35:00Z",endsAt:"2026-11-10T11:30:00Z",location:"Hollin University",notes:""};
const args={firstEventId:"a",secondEventId:"b",modes:["TRANSIT","WALK"],arrivalBufferMinutes:10};
// The events above are on 2026-11-10; a check only treats an event as upcoming before it starts, so pin the clock before it.
beforeEach(()=>{vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-11-08T00:00:00Z"));vi.clearAllMocks();m.read.mockImplementation(async(user,id)=>{if(user!=="owner")throw new Error("not found");return id==="a"?first:second;});m.route.mockResolvedValue(undefined);});
afterEach(()=>{vi.useRealTimers();});
it("provides honest unavailable status and usable directions without inventing minutes",async()=>{
 const result=await checkCalendarTransport("owner",args);
 expect(result).toMatchObject({status:"route_unavailable",availableMinutes:35,arrivalBufferMinutes:10});
 expect(result.estimates?.every(option=>!option.estimate&&option.directionsUrl.startsWith("https://www.google.com/maps/dir/"))).toBe(true);
 expect(result.caveats?.some(value=>value.includes("estimated"))).toBe(true);
 expect(m.read.mock.calls.every(([owner])=>owner==="owner")).toBe(true);
});
it("compares actual mode estimates and retains the chosen buffer as an assumption",async()=>{
 m.route.mockResolvedValue({minutes:30,mode:"TRANSIT",provider:"Google Routes",checkedAt:"2026-11-08T00:00:00Z"});
 const result=await checkCalendarTransport("owner",args);
 expect(result).toMatchObject({status:"checked",estimates:[{remainingMinutes:-5},{remainingMinutes:-5}]});
 expect(m.route.mock.calls[0].at(-1)).toMatchObject({mode:"TRANSIT",fresh:true});
});
it("cannot use forged owners/arguments or route unknown ends and online events",async()=>{
 await expect(checkCalendarTransport("foreign",args)).rejects.toThrow("not found");
 await expect(checkCalendarTransport("owner",{...args,userId:"foreign"})).rejects.toThrow("INVALID");
 m.read.mockResolvedValue({...first,endsAt:undefined});
 expect(await checkCalendarTransport("owner",args)).toMatchObject({status:"needs_clarification"});expect(m.route).not.toHaveBeenCalled();
});
