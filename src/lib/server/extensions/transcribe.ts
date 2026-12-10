/**
 * Voice entries: a short recording, written down by the user's own AI provider.
 * Providers with a speech-to-text endpoint (OpenAI, Groq, Mistral) get the audio
 * as a file; Google gets it inline with a short instruction. Other providers have
 * no speech input, so voice is offered only for these. The recording is sent once
 * and never kept.
 */
import { ExtensionError } from "./store";

/** 16 kHz mono WAV from the page, five minutes at most (about 9.6 MB). */
export const VOICE_MAX_BYTES = 10 * 1024 * 1024;
export const VOICE_MAX_SECONDS = 300;

type Target = { provider: string; connection: { baseUrl: string; apiKey: string }; model: string };
type Kind = "openai" | "groq" | "mistral" | "google";

/** How each provider writes speech down, and with which model. */
const SPEECH: Record<Kind, { model: (main: string) => string; host: string }> = {
  openai: { model: () => "gpt-transcribe", host: "api.openai.com" },
  groq: { model: () => "whisper-large-v3-turbo", host: "api.groq.com" },
  mistral: { model: () => "voxtral-mini-latest", host: "api.mistral.ai" },
  // Gemini models take audio themselves, so the main model listens.
  google: { model: (main) => main, host: "generativelanguage.googleapis.com" },
};

/** Which way to send speech to this provider, or null when it has none. Only the provider's own address counts. */
export function speechKind(target: Pick<Target, "provider" | "connection"> | null): Kind | null {
  if (!target || !Object.hasOwn(SPEECH, target.provider)) return null;
  const kind = target.provider as Kind;
  try {
    return new URL(target.connection.baseUrl).hostname === SPEECH[kind].host ? kind : null;
  } catch {
    return null;
  }
}

const LANGUAGES: Record<string, string> = { en: "en", "zh-CN": "zh", ja: "ja" };

const INSTRUCTION = "Write down this voice diary entry word for word, in the language it is spoken. Leave out filler words (um, uh) and false starts, add punctuation, and start a new paragraph where the speaker moves to a new thought. Reply with the text only.";

function isWav(audio: Uint8Array) {
  const head = (from: number, to: number) => String.fromCharCode(...audio.subarray(from, to));
  return audio.length > 44 && head(0, 4) === "RIFF" && head(8, 12) === "WAVE";
}

async function failure(response: Response) {
  const status = response.status;
  await response.body?.cancel().catch(() => undefined);
  // A refused key or an empty balance is the user's to fix in Settings; anything else may pass.
  throw new ExtensionError(status === 401 || status === 403 || status === 402 ? "needs_consent" : "unavailable", [`provider answered ${status}`]);
}

/** Writes down a recording with the user's AI provider. Returns plain text, paragraphs split by blank lines. */
export async function transcribe(audio: Uint8Array, locale: string, target: Target | null, fetcher: typeof fetch = fetch): Promise<string> {
  const kind = speechKind(target);
  if (!kind || !target) throw new ExtensionError("unavailable", ["voice needs OpenAI, Google, Groq or Mistral as the AI provider"]);
  if (!isWav(audio) || audio.length > VOICE_MAX_BYTES) throw new ExtensionError("invalid", ["a WAV recording under 10 MB"]);
  const { baseUrl, apiKey } = target.connection;
  const model = SPEECH[kind].model(target.model);
  const signal = AbortSignal.timeout(120_000);
  if (kind === "google") {
    const origin = new URL(baseUrl).origin;
    const response = await fetcher(`${origin}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST", signal, redirect: "error",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: INSTRUCTION }, { inline_data: { mime_type: "audio/wav", data: Buffer.from(audio).toString("base64") } }] }], generationConfig: { temperature: 0 } }),
    });
    if (!response.ok) await failure(response);
    const body = await response.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    return tidy((body.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join(""));
  }
  const form = new FormData();
  form.append("file", new Blob([audio as BlobPart], { type: "audio/wav" }), "entry.wav");
  form.append("model", model);
  // Whisper and Voxtral take one language hint; OpenAI's model finds the language itself.
  if (kind !== "openai" && LANGUAGES[locale]) form.append("language", LANGUAGES[locale]);
  if (kind !== "mistral") form.append("prompt", "A voice diary entry. Leave out filler words.");
  form.append("response_format", "json");
  const response = await fetcher(`${baseUrl.replace(/\/$/, "")}/audio/transcriptions`, {
    method: "POST", signal, redirect: "error", headers: { authorization: `Bearer ${apiKey}` }, body: form,
  });
  if (!response.ok) await failure(response);
  const body = await response.json() as { text?: string };
  return tidy(body.text ?? "");
}

/** Trims the text and keeps at most a few blank-line paragraph breaks; caps its length like an entry's. */
export function tidy(value: string) {
  return value.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 20_000);
}
