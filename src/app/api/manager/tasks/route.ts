import { localizedCopy, resolveLocale } from "@/lib/preferences";
import {after,NextRequest,NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {enqueueAgentTask,listAgentTasks,processAgentTaskBatch} from "@/lib/server/agent-background-tasks";
import {canStartAgentTask} from "@/lib/server/agent-task-routing";
export const runtime="nodejs";export const maxDuration=300;
const requestLocale = (request: NextRequest) => resolveLocale("auto", request.cookies.get("NEXT_LOCALE")?.value ?? request.headers.get("accept-language") ?? undefined);
export const GET=withRouteAuth(async (user, request:NextRequest)=>{
 return NextResponse.json({tasks:await listAgentTasks(user.id,undefined,requestLocale(request)),canStart:await canStartAgentTask(user.id)});
},{bearer:true});
export const POST=withRouteAuth(async(user,request:NextRequest)=>{
 const locale=requestLocale(request);
 try{const task=await enqueueAgentTask(user.id,await request.json(),undefined,locale);if(task.status==="queued")after(async()=>{await processAgentTaskBatch();});return NextResponse.json({task},{status:202});}
 catch(error){const message=error instanceof Error?error.message:"";const code=["TASK_INVALID_INPUT","TASK_CONVERSATION_NOT_FOUND","TASK_PARENT_NOT_FOUND","TASK_REQUEST_CONFLICT","TASK_QUEUE_FULL"].includes(message)?message:"TASK_UNAVAILABLE";const status=code==="TASK_INVALID_INPUT"?400:code.endsWith("_NOT_FOUND")?404:code==="TASK_REQUEST_CONFLICT"||code==="TASK_QUEUE_FULL"?409:503;return NextResponse.json({error:status===400?localizedCopy(locale,"Invalid task request.","任务请求无效。","タスクのリクエストが無効です。"):status===404?localizedCopy(locale,"Conversation or parent task not found.","找不到对话或上级任务。","会話または親タスクが見つかりません。"):status===409?localizedCopy(locale,"Task request conflicts or the queue is full.","任务请求冲突，或队列已满。","タスクのリクエストが競合しているか、キューがいっぱいです。"):localizedCopy(locale,"Background tasks are temporarily unavailable. Please try again later.","后台任务暂时无法使用，请稍后重试。","バックグラウンドタスクは現在利用できません。しばらくしてからお試しください。"),code},{status});}
},{bearer:true});
