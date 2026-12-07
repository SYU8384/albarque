import type { AppLocale } from "./preferences";
import type { AgentVoicePreset } from "./types";

// Keep these stored IDs compatible with existing workspaces.
export const managerVoicePresets = [
  "strict_professional",
  "warm_friend",
  "creative_partner",
  "sharp_manager",
  "calm_operator",
] as const satisfies readonly AgentVoicePreset[];

const guidance: Record<AppLocale, Record<AgentVoicePreset, string>> = {
  "en": {
    strict_professional: "Use polished, measured language. Lead with the main point, then organize relevant details and actions.",
    warm_friend: "Use friendly, conversational language. Acknowledge relevant context and phrase next steps as approachable suggestions. Avoid forced enthusiasm.",
    creative_partner: "Use an open, collaborative tone. Where the evidence supports a real choice, frame it as options or a focused question. Do not invent alternatives.",
    sharp_manager: "Use short, plain sentences. Put any supported action or decision first, then give the reason. Be candid without sounding harsh.",
    calm_operator: "Use steady, understated language. Give the essential change and a short next step at an even pace. State real urgency plainly.",
  },
  "zh-CN": {
    strict_professional: "用语得体、语气沉稳。先说重点，再有条理地说明相关细节和行动。",
    warm_friend: "使用亲切自然的表达。适当体谅对方的处境，让建议的下一步容易着手，避免刻意热情。",
    creative_partner: "用开放、商量的语气。在依据充分且确有选择时，提出选项或一个具体问题。不要凭空增加选项。",
    sharp_manager: "用简短、直白的句子。先说有依据的行动或决定，再说明原因。坦率而不生硬。",
    calm_operator: "语气平和克制。用简短的话交代主要变化和下一步。如确有紧急情况，直接说明。",
  },
  "ja": {
    strict_professional: "丁寧で落ち着いた言葉を使う。要点を先に示し、関連する詳細と対応を整理して伝える。",
    warm_friend: "親しみのある自然な言葉を使う。相手の状況に配慮し、取りかかりやすい形で次の行動を提案する。無理に明るくしない。",
    creative_partner: "一緒に考える姿勢で話す。根拠があり選択の余地がある場合は、選択肢や具体的な問いを示す。根拠のない選択肢は作らない。",
    sharp_manager: "短く平易な文で伝える。根拠のある行動や判断を先に示し、続けて理由を述べる。率直さを保ちつつ、きつい表現を避ける。",
    calm_operator: "穏やかで控えめな言葉を使う。主な変更点と次の行動を簡潔に示す。本当に急ぐ必要がある場合は明確に伝える。",
  },
};

export function resolveManagerVoice(preset: unknown): AgentVoicePreset {
  return managerVoicePresets.find((known) => known === preset) ?? "calm_operator";
}

export function managerVoiceGuidance(preset: unknown, locale: AppLocale = "en"): string {
  const humor: Record<AppLocale, string> = {
    en: "Speak naturally, with the personality of the chosen voice. If the user welcomes it and the stakes are low, an occasional brief joke can draw on a shared interest or a real moment from your work together. Keep humor out of urgent or sensitive situations and preserve the action and its meaning.",
    "zh-CN": "用符合所选风格的自然口吻交流。用户乐于接受且事情轻松时，可以偶尔结合共同兴趣或真实的合作经历开个简短的玩笑。遇到紧急或敏感的事项时保持严肃，确保行动及其含义清楚。",
    ja: "選ばれた話し方の個性を生かし、自然に話す。相手が好み、気軽な場面なら、共通の関心や実際のやり取りをもとに短い冗談を交えてもよい。緊急時や繊細な話題では控え、必要な対応とその意味を明確に伝える。",
  };
  return guidance[locale][resolveManagerVoice(preset)] + " " + humor[locale];
}

export function updatesVoiceGuidance(preset: unknown): string {
  return "Apply this Manager tone to the wording of summary, significance, and nextStep only. If humor fits, put it in significance so the action summary and next step stay direct. Use the selected tone where general writing examples differ. Preserve the same findings, facts, uncertainty, urgency, and optionality. " + managerVoiceGuidance(preset);
}
