import {NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {productChatContext,resetProductChatContext} from "@/lib/server/product-chat-context";
export const runtime="nodejs";
export const GET=withRouteAuth(async user=>NextResponse.json(await productChatContext(user.id)),{bearer:true,fallback:{message:"Could not load chat context."}});
export const POST=withRouteAuth(async user=>NextResponse.json(await resetProductChatContext(user.id)),{bearer:true,fallback:{message:"Could not reset chat context."}});
