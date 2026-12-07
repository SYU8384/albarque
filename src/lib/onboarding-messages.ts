import type { AgentVoicePreset, OnboardingTodoKind } from "./types";

export type OnboardingMessageContext = {
  agentName: string;
  itemLabel: string;
};

export type OnboardingTranslator = (
  key: string,
  vars?: Record<string, string | number>
) => string;

const CONNECT_EMAIL_BY_PERSONALITY: Record<AgentVoicePreset, (ctx: OnboardingMessageContext) => string> = {
  strict_professional: ({ agentName, itemLabel }) =>
    `${agentName} here. ${itemLabel} enables inbox management. Sign in with Google or Microsoft, or follow the guide for another provider. I'll draft replies for your approval and flag what needs attention.`,
  warm_friend: ({ agentName, itemLabel }) =>
    `Hey! I'm ${agentName}. Let's set up ${itemLabel}. Use Google or Microsoft sign-in, or the short guide for another mailbox. You'll review replies before anything is sent.`,
  creative_partner: ({ agentName, itemLabel }) =>
    `${agentName} here! ${itemLabel} lets me organize incoming email and draft replies. Pick your provider and follow its connection steps. Gmail and Outlook use secure sign-in without an app password.`,
  sharp_manager: ({ agentName, itemLabel }) =>
    `${agentName} reporting in. Start with ${itemLabel}: choose your provider and connect securely. I'll triage incoming mail and prepare replies; you approve every send.`,
  calm_operator: ({ agentName, itemLabel }) =>
    `Hi - ${agentName} here. Open ${itemLabel}, choose your provider, and follow the setup guide. Gmail and Outlook use provider sign-in; other services explain which password they need. Replies always need your approval.`
};

const MESSAGES_BY_KIND: Record<OnboardingTodoKind, Record<AgentVoicePreset, (ctx: OnboardingMessageContext) => string>> = {
  connect_email: CONNECT_EMAIL_BY_PERSONALITY
};

export function getOnboardingMessageKey(kind: OnboardingTodoKind, voicePreset: AgentVoicePreset): string {
  const fallbackVoice = (MESSAGES_BY_KIND[kind] && voicePreset in MESSAGES_BY_KIND[kind])
    ? voicePreset
    : "calm_operator";
  return `onboarding.${kindToNamespace(kind)}.${fallbackVoice}`;
}

function kindToNamespace(kind: OnboardingTodoKind): string {
  if (kind === "connect_email") return "connectEmail";
  return kind;
}

export function getOnboardingMessage(
  kind: OnboardingTodoKind,
  voicePreset: AgentVoicePreset,
  context: OnboardingMessageContext,
  t?: OnboardingTranslator
): string {
  if (t) {
    return t(getOnboardingMessageKey(kind, voicePreset), {
      agentName: context.agentName,
      itemLabel: context.itemLabel
    });
  }
  const byKind = MESSAGES_BY_KIND[kind];
  const builder = byKind[voicePreset] ?? byKind.calm_operator;
  return builder(context);
}
