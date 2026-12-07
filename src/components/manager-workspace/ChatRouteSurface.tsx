"use client";

import { ManagerConversationSurface } from "./ManagerConversationSurface";
import { AiFeatureNotice, useAiCapabilities } from "./AiFeatureNotice";

export function ChatRouteSurface({ active = true }: { active?: boolean } = {}) {
  const ai = useAiCapabilities();
  return <><AiFeatureNotice ai={ai} /><ManagerConversationSurface active={active} /></>;
}
export function UpdatesRouteSurface({ active = true }: { active?: boolean }) {
  const ai = useAiCapabilities();
  return <><AiFeatureNotice ai={ai} /><ManagerConversationSurface updatesOnly active={active} /></>;
}
