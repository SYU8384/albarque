import type { ChatMessage } from "./types";

// Body strings of messages that were sent by older code paths and should
// never reach the user. Stripped at render time so a stale Supabase row
// or localStorage cache from before the redaction still renders clean.
const LEGACY_CHAT_MESSAGE_BODIES = new Set<string>([
  "Initial OpenClaw-style workspace files were created."
]);

// Prefix of internal rule-drafting instruction prompts that older
// CategoryManager code sent through POST /api/agent as the "user" turn
// (mode propose_email_triage_rule). Those turns and the assistant reply
// that followed them were persisted into the chat transcript even though
// the user never typed them. Stripped at render time so stale persisted
// rows and caches render clean.
const INTERNAL_TRIAGE_RULE_PROMPT_PREFIX = "The destination is fixed to ";

function isInternalTriageRulePrompt(message: ChatMessage): boolean {
  return message.role === "user" && message.body.startsWith(INTERNAL_TRIAGE_RULE_PROMPT_PREFIX);
}

export function filterLegacyChatMessages(messages: ChatMessage[] | undefined): ChatMessage[] {
  if (!messages) {
    return [];
  }
  const filtered: ChatMessage[] = [];
  let skipNextAssistant = false;
  for (const message of messages) {
    if (LEGACY_CHAT_MESSAGE_BODIES.has(message.body)) {
      continue;
    }
    if (isInternalTriageRulePrompt(message)) {
      skipNextAssistant = true;
      continue;
    }
    if (skipNextAssistant && message.role === "assistant") {
      skipNextAssistant = false;
      continue;
    }
    skipNextAssistant = false;
    filtered.push(message);
  }
  return filtered;
}
