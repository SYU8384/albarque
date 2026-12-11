import {NextRequest,NextResponse} from "next/server";
import {requireCronSecret} from "@/lib/server/route-envelope";
import {ConnectedUpdatesScopeDisabled,runConnectedUpdates} from "@/lib/server/connected-updates-drain";
export const runtime="nodejs";
export const maxDuration=300;
// Scope and flag selection live in the shared drain; the host Background drain runs the same code.
// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function POST(request:NextRequest){
 const denied=requireCronSecret(request);if(denied)return denied;
 try{
  return NextResponse.json(await runConnectedUpdates(request.nextUrl.searchParams.get("scope"),{signal:request.signal,sampleQueue:request.nextUrl.searchParams.get("metrics")==="1"}));
 }catch(error){
  if(error instanceof ConnectedUpdatesScopeDisabled)return NextResponse.json({error:error.message},{status:409});
  throw error;
 }
}
// Auth: cron route, checked by requireCronSecret.
// nosemgrep: albarque-api-route-without-route-auth
export async function GET(request: NextRequest) { return POST(request); }
