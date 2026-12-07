import { redirect } from "next/navigation";

export default function ChatView(): never {
  redirect("/manager" as never);
}
